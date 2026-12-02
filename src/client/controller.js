import { createTransport } from './transport.js'
import { newRequestId } from './request-id.js'
import { forkBlockReason } from './format.js'
import { keepBoardOnArchive } from './archive-navigation.js'
import { KINDS as KIND_ORDER, MAX_BODY, MAX_TITLE, ROUTES as API } from '../shared/protocol.js'
import { ALL_GROUPS, DEFAULT_GROUPS, cardGroupId } from '../shared/groups.js'
import { pendingThreadAction } from '../shared/thread-status.js'

const boardTables = ['cards', 'threads', 'groups', 'positions', 'edges', 'deletions']

/** Keep local writes confirmed after a board read began, unless the read has a newer revision. */
function reconcileRead(records, initial, current) {
  if (initial === current) return records
  const original = new Map(initial.map(record => [record.id, record]))
  const result = new Map(records.map(record => [record.id, record]))
  for (const record of current) {
    const fromRead = result.get(record.id)
    if (record !== original.get(record.id) && (!fromRead || record.rev > fromRead.rev)) {
      result.set(record.id, record)
    }
  }
  return [...result.values()]
}

/** Own the panel state and transport for one loaded DSH client. */
export function createBoardController(React, tr, clientServices) {

  const { api, messageOf, readBoard, readLatestTurn } = createTransport(tr)

  // ---------------------------------------------------------------- store
  const viewKey = 'dsh-cardbench.view.v1'
  function readView() {
    try {
      const view = window.localStorage.getItem(viewKey)
      return view === 'split' || view === 'canvas' ? view : 'grid'
    } catch {
      return 'grid'
    }
  }

  function changeView(view) {
    if (view === state.view) return
    if (view !== 'split') closeDrawer()
    set({ view })
    try {
      window.localStorage.setItem(viewKey, view)
    } catch {
      /* The in-memory choice survives panel switches when storage is unavailable. */
    }
  }

  const listeners = new Set()
  let boardETag
  const navigationKey = 'dsh-cardbench.navigation.v1'
  let navigation
  try {
    navigation = JSON.parse(window.sessionStorage.getItem(navigationKey))
  } catch { /* Some DSH clients disable browser storage. */ }
  let state = {
    phase: 'idle',
    cards: [],
    threads: [],
    positions: [],
    edges: [],
    deletions: [],
    deleteTarget: null,
    archivedSessionIds: new Set(),
    kinds: KIND_ORDER.slice(),
    groups: DEFAULT_GROUPS,
    groupFilter: ALL_GROUPS,
    boardStatus: navigation?.boardStatus === 'archived' ? 'archived' : 'active',
    section: navigation?.section === 'tree' ? 'tree' : 'board',
    treeCardId: typeof navigation?.treeCardId === 'string' ? navigation.treeCardId : null,
    view: readView(),
    noteErrors: {},
    query: '',
    composer: '',
    composerKind: 'idea',
    openCardId: null,
    drawerEdit: null,
    discussDraft: '',
    discussBusy: false,
    discussMode: 'new',
    forkThreadId: null,
    renamingThread: null,
    renameDraft: '',
    drawerError: null,
    showArchivedThreads: false,
    error: null,
    toast: null,
    busy: false,
  }

  function getSnapshot() {
    return state
  }

  function subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  let composerAttempt
  function set(patch) {
    // Clearing the text explicitly abandons the original post, even if the user
    // types identical text next. Board refreshes never replace the composer text.
    if (patch.composer === '' && state.composer !== '') composerAttempt = undefined
    // An ETag describes the Host snapshot, not a locally amended set of rows.
    if (boardETag && boardTables.some(key => Object.hasOwn(patch, key) && patch[key] !== state[key])) boardETag = undefined
    state = { ...state, ...patch }
    for (const listener of [...listeners]) listener()
  }

  function useStore(select = getSnapshot) {
    const read = () => select(state)
    return React.useSyncExternalStore(subscribe, read, read)
  }

  // DSH owns this set. Workspace renames, pins and ordering changes do not affect Cardbench.
  function followSessionArchives(list) {
    let active = true
    let previousIds
    function refreshArchives() {
      if (!active) return
      const snapshot = list?.getSnapshot?.()
      const ids = snapshot?.archivedSessionIds
      if (!ids || snapshot.phase === 'pending' || ids === previousIds) return
      previousIds = ids
      const current = state.archivedSessionIds
      if (ids.length === current.size && ids.every(id => current.has(id))) return
      set({ archivedSessionIds: new Set(ids) })
    }
    const unsubscribe = list?.subscribe?.(refreshArchives)
    refreshArchives()
    return () => {
      active = false
      unsubscribe?.()
    }
  }

  function isSessionArchived(sessionId) {
    // The host batches notifications. A click can arrive just before our listener runs.
    const snapshot = clientServices.workspaces?.list?.getSnapshot?.()
    if (snapshot?.phase !== 'pending' && snapshot?.archivedSessionIds) {
      const archived = snapshot.archivedSessionIds.includes(sessionId)
      if (archived !== state.archivedSessionIds.has(sessionId)) {
        set({ archivedSessionIds: new Set(snapshot.archivedSessionIds) })
      }
      return archived
    }
    return state.archivedSessionIds.has(sessionId)
  }

  let navigationVersion = 0
  // The host unmounts the panel on navigation but keeps this controller and its drafts.
  function leavePage() {
    navigationVersion++
    if (state.deleteTarget) set({ deleteTarget: null })
  }

  function isCurrentDetail(version, cardId) {
    const currentCard = state.section === 'tree' ? state.treeCardId : state.openCardId
    return version === navigationVersion && currentCard === cardId
  }

  function navigate(patch) {
    navigationVersion++
    set({ drawerError: null, ...patch })
    const { section, boardStatus, treeCardId } = state
    try {
      window.sessionStorage.setItem(navigationKey, JSON.stringify({ section, boardStatus, treeCardId }))
    } catch { /* Navigation remains available in memory. */ }
  }

  function openIdeaTree(cardId) {
    const available = state.cards.filter((card) => card.status === state.boardStatus)
    const root = available.find((card) => card.id === cardId)
      ?? available.find((card) => card.id === state.treeCardId) ?? available[0]
    navigate({ section: 'tree', treeCardId: root?.id ?? null, openCardId: null, drawerEdit: null })
  }

  function changeBoardStatus(boardStatus) {
    closeDrawer()
    const root = state.cards.find((card) => card.status === boardStatus)
    navigate({ boardStatus, query: '', treeCardId: root?.id ?? null })
  }

  function showBoard() {
    if (state.view === 'split' && state.treeCardId) openCard(state.treeCardId)
    navigate({ section: 'board' })
  }

  let toastTimer = null
  function showToast(message, actionLabel, action) {
    if (toastTimer !== null) clearTimeout(toastTimer)
    set({ toast: { message, actionLabel, action } })
    toastTimer = setTimeout(() => {
      toastTimer = null
      set({ toast: null })
    }, 5000)
  }

  // ---------------------------------------------------------------- transport
  function sortCards(cards) {
    return cards.slice().sort((a, b) => {
      if (a.updatedAt === b.updatedAt) return a.id < b.id ? 1 : -1
      return a.updatedAt < b.updatedAt ? 1 : -1
    })
  }

  function upsert(card, allowInsert = false) {
    const existing = findCard(card.id)
    if ((!existing && !allowInsert) || existing?.rev > card.rev) return
    set({ cards: sortCards([card, ...state.cards.filter((item) => item.id !== card.id)]) })
  }

  function groupState(groups) {
    const active = id => groups.some(group => group.id === id && !group.deleted)
    return {
      groups,
      groupFilter: state.groupFilter === null || active(state.groupFilter) ? state.groupFilter : ALL_GROUPS,
      composerKind: active(state.composerKind) ? state.composerKind : null,
    }
  }

  function filterGroup(id) {
    const composerKind = id === ALL_GROUPS ? cardGroupId({ kind: 'idea' }, state.groups) : id
    set({ groupFilter: id, ...(state.composer.trim() ? {} : { composerKind }) })
  }

  async function writeGroup(verb, payload, ifRev) {
    function accept(group) {
      if (!group || state.groups.some(row => row.id === group.id && row.rev >= group.rev)) return
      const groups = state.groups.some(row => row.id === group.id)
        ? state.groups.map(row => row.id === group.id ? group : row)
        : [...state.groups, group]
      set(groupState(groups))
    }
    try {
      const data = await send(verb, payload, ifRev)
      if (!data?.group) throw new Error(tr('errIncompleteResponse'))
      accept(data.group)
      return data.group
    } catch (error) {
      accept(error.data?.group)
      throw error
    }
  }

  async function moveToGroup(card, groupId) {
    try {
      const data = await send('update', { id: card.id, groupId }, card.rev)
      upsert(data.card)
    } catch (error) {
      if (error.data?.card) upsert(error.data.card)
      throw error
    }
  }

  let latestRead = 0
  async function load({ background = false, signal } = {}) {
    if (background && state.phase === 'loading') return
    const request = ++latestRead
    const initial = state
    if (!background) set({ phase: 'loading', error: null })
    try {
      const result = await readBoard(boardETag, signal)
      if (request !== latestRead || signal?.aborted) return
      if (result.unchanged) {
        if (state.phase !== 'ready') set({ phase: 'ready', error: null })
        return
      }
      const { data } = result
      if (!Array.isArray(data?.cards) || ['threads', 'groups', 'positions', 'edges', 'deletions'].some(
        field => data[field] !== undefined && !Array.isArray(data[field]))) {
        throw new Error(tr('errBoardFormat'))
      }
      const cards = sortCards(reconcileRead(data.cards, initial.cards, state.cards))
      const canCacheSnapshot = boardTables.every(key => initial[key] === state[key])
      const lostOpenCard = state.openCardId && !cards.some(card => card.id === state.openCardId)
      if (lostOpenCard) navigationVersion++
      set({
        phase: 'ready',
        ...(state.phase === 'error' ? { error: null } : {}),
        ...(lostOpenCard ? { openCardId: null, drawerEdit: null, drawerError: null } : {}),
        cards,
        threads: reconcileRead(data.threads ?? [], initial.threads, state.threads),
        positions: reconcileRead(data.positions ?? [], initial.positions, state.positions),
        edges: reconcileRead(data.edges ?? [], initial.edges, state.edges),
        deletions: data.deletions ?? [],
        kinds: Array.isArray(data?.kinds) && data.kinds.length > 0 ? data.kinds : KIND_ORDER.slice(),
        ...groupState(reconcileRead(data.groups ?? DEFAULT_GROUPS, initial.groups, state.groups)),
      })
      boardETag = canCacheSnapshot ? result.etag : undefined
    } catch (error) {
      if (request === latestRead && !signal?.aborted && (!background || !state.cards.length)) {
        set({ phase: 'error', error: messageOf(error) })
      }
    }
  }

  let pendingWrites = 0
  async function send(verb, payload, ifRev) {
    pendingWrites++
    if (pendingWrites === 1) set({ busy: true })
    try {
      const body = { verb, payload }
      if (ifRev !== undefined) body.ifRev = ifRev
      return await api(API.dispatch, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    } finally {
      pendingWrites--
      if (pendingWrites === 0) set({ busy: false })
    }
  }

  function rememberDeletion(plan) {
    set({ deletions: [...state.deletions.filter(row => row.cardId !== plan.cardId), plan] })
  }

  async function planNodeDeletion({ cardId, nodeId }, mode, signal) {
    const data = await api(API.dispatch, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal,
      body: JSON.stringify({ verb: 'planNodeDeletion', payload: { cardId, nodeId, mode } }),
    })
    if (!data?.ok || data.plan?.cardId !== cardId || data.plan.nodeId !== nodeId || data.plan.mode !== mode ||
      typeof data.plan.title !== 'string' || typeof data.plan.token !== 'string' || !data.plan.token ||
      !['directChildren', 'nodeCount', 'sessionCount', 'sharedSessionCount', 'edgeCount'].every(
        field => Number.isSafeInteger(data.plan[field]) && data.plan[field] >= 0)) throw new Error(tr('errIncompleteResponse'))
    if (data.plan.pending && !signal?.aborted) rememberDeletion(data.plan)
    return data.plan
  }

  async function deleteNode(plan) {
    const { cardId, nodeId, mode, token } = plan
    let data
    try {
      data = await send('deleteNode', { cardId, nodeId, mode, token })
      if (!data?.ok || data.cardId !== cardId || data.nodeId !== nodeId || !Array.isArray(data.deletedNodeIds)) {
        throw new Error(tr('errIncompleteResponse'))
      }
    } catch (error) {
      if (error.code === 'stale_revision') {
        set({ deletions: state.deletions.filter(row => row.token !== token) })
      } else if (error.data?.plan?.pending) rememberDeletion(error.data.plan)
      void load({ background: true })
      throw error
    }
    const ids = new Set(data.deletedNodeIds)
    const removed = end => end.cardId === cardId && (data.deletedCard || ids.has(end.nodeId))
    // Invalidate older reads before pruning confirmed removals. The fresh board also
    // provides promoted roots, updated parent links and rewritten graph endpoints.
    latestRead++
    boardETag = undefined
    set({
      cards: data.deletedCard ? state.cards.filter(card => card.id !== cardId) : state.cards,
      threads: state.threads.filter(row => row.cardId !== cardId || (!data.deletedCard && !ids.has(row.id))),
      positions: data.deletedCard ? state.positions.filter(row => row.id !== cardId) : state.positions,
      edges: state.edges.filter(row => !removed(row.a) && !removed(row.b)),
      deletions: state.deletions.filter(row => row.token !== token),
    })
    if (data.deletedCard && state.openCardId === cardId) closeDrawer()
    showToast(tr('nodeDeleted').replace('{title}', () => plan.title), null, null)
    await load()
    return data
  }

  function mergePosition(position) {
    const prior = state.positions.find(record => record.id === position.id)
    if (!prior || prior.rev < position.rev) {
      set({ positions: [...state.positions.filter(record => record.id !== position.id), position] })
    }
  }

  const movingCards = new Set()
  async function moveCard(id, x, y, ifRev) {
    const card = findCard(id)
    if (card?.status !== 'active' || card.pendingAction || movingCards.has(id)) return
    movingCards.add(id)
    try {
      const result = await send('moveCard', { id, x, y }, ifRev)
      if (result?.position?.id !== id || !Number.isInteger(result.position.rev)) throw new Error(tr('errIncompleteResponse'))
      mergePosition(result.position)
    } catch (error) {
      if (error.data?.position?.id === id) mergePosition(error.data.position)
      else void load({ background: true })
      showToast(error.code === 'stale_revision' ? tr('canvasConflict') : messageOf(error), null, null)
    } finally {
      movingCards.delete(id)
    }
  }

  async function changeEdge(verb, a, b, expectedRev) {
    const same = (p, q) => p.cardId === q.cardId && p.nodeId === q.nodeId
    const prior = state.edges.find(edge => same(edge.a, a) && same(edge.b, b))
    function accept(edge) {
      if (!edge || state.edges.some(row => row.id === edge.id && row.rev >= edge.rev)) return
      set({ edges: [...state.edges.filter(row => row.id !== edge.id), edge] })
    }
    try {
      const result = await send(verb, { a, b }, expectedRev ?? prior?.rev ?? 0)
      if (!result?.ok || typeof result.changed !== 'boolean' || !Object.hasOwn(result, 'edge') ||
        (result.changed && !Number.isSafeInteger(result.edge?.rev))) throw new Error(tr('errIncompleteResponse'))
      accept(result.edge)
      return result
    } catch (error) {
      accept(error.data?.edge)
      showToast(messageOf(error))
      return null
    }
  }

  // ---------------------------------------------------------------- actions
  /** First line is the title; the rest is the body — one box, one gesture. */
  function splitNote(text) {
    const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
    const title = (lines.shift() ?? '').trim()
    const body = lines.join('\n').replace(/^\n+/, '')
    let sizeError = ''
    if (title.length > MAX_TITLE) sizeError = tr('composerTitleLimit').replace('{n}', MAX_TITLE)
    else if (body.length > MAX_BODY) sizeError = tr('composerBodyLimit').replace('{n}', MAX_BODY)
    return { title, body, sizeError }
  }

  const elements = { composer: null, board: null }
  function focusComposer() {
    try {
      elements.composer?.focus()
    } catch {
      /* focus is best-effort */
    }
  }

  async function createNote() {
    const draft = state.composer
    const kind = state.composerKind
    const version = navigationVersion
    const focus = globalThis.document?.activeElement
    const { title, body, sizeError } = splitNote(draft)
    if (!title || sizeError || state.busy) return
    const placement = state.view === 'canvas' && elements.canvasPlacement?.()
    // Snapshot the submitted group. A concurrent deletion can reset the picker to
    // ungrouped while the original write is committed but still unacknowledged.
    const resetGroup = id => id != null && state.composerKind === null && state.groups.some(group => group.id === id && group.deleted)
    if (!composerAttempt || composerAttempt.title !== title || composerAttempt.body !== body ||
        (composerAttempt.groupId !== kind && !resetGroup(composerAttempt.groupId))) {
      composerAttempt = { title, body, groupId: kind, kind: KIND_ORDER.includes(kind) ? kind : 'idea', requestId: newRequestId() }
    }
    const attempt = composerAttempt
    try {
      const data = await send('create', attempt)
      if (!data?.ok || !data.card?.id) throw new Error(tr('errIncompleteResponse'))
      const sameAttempt = composerAttempt === attempt
      if (sameAttempt) composerAttempt = undefined
      upsert(data.card, true)
      if (placement && data.card.status === 'active' && !data.card.pendingAction && !state.positions.some(p => p.id === data.card.id)) {
        void moveCard(data.card.id, placement.x, placement.y, 0)
      }
      if (!sameAttempt || state.composer !== draft || (state.composerKind !== kind && !resetGroup(kind))) return
      set({ composer: '', error: null })
      if (state.groupFilter !== ALL_GROUPS && state.groupFilter !== kind) {
        showToast(tr('postedOtherGroup'), tr('showGroup'), () => filterGroup(cardGroupId(data.card, state.groups)))
      }
      if (version !== navigationVersion || focus !== globalThis.document?.activeElement) return
      try {
        if (elements.board) elements.board.scrollTop = 0
      } catch {
        /* scrolling is best-effort */
      }
      focusComposer()
    } catch (error) {
      if (composerAttempt !== attempt) return
      // The Host checks the stored creation before group availability. A refused
      // group therefore proves the card was never created under this request.
      if (error.code === 'group_unavailable') composerAttempt = undefined
      set({ error: error.code === 'card_create_retired' ? tr('composerAlreadyDeleted') : messageOf(error) })
    }
  }

  function findCard(cardId) {
    return state.cards.find((card) => card.id === cardId) ?? null
  }

  let indexedThreads
  let threadsByCard
  let sessionsByCard
  function indexThreads() {
    if (indexedThreads !== state.threads) {
      threadsByCard = new Map()
      sessionsByCard = new Map()
      for (const thread of state.threads) {
        if (!threadsByCard.has(thread.cardId)) threadsByCard.set(thread.cardId, [])
        threadsByCard.get(thread.cardId).push(thread)
        if (thread.sessionId) {
          if (!sessionsByCard.has(thread.cardId)) sessionsByCard.set(thread.cardId, [])
          sessionsByCard.get(thread.cardId).push(thread)
        }
      }
      indexedThreads = state.threads
    }
  }

  const emptyThreads = Object.freeze([])
  function getNodesFor(cardId) {
    indexThreads()
    return threadsByCard.get(cardId) ?? emptyThreads
  }
  function getThreadsFor(cardId) {
    indexThreads()
    return sessionsByCard.get(cardId) ?? emptyThreads
  }

  function openCard(cardId) {
    navigationVersion++
    set({
      openCardId: cardId,
      drawerEdit: null,
      drawerError: null,
      discussDraft: '',
      discussMode: 'new',
      forkThreadId: null,
      renamingThread: null,
      renameDraft: '',
      showArchivedThreads: false,
    })
  }

  function closeDrawer() {
    navigationVersion++
    set({ openCardId: null, drawerEdit: null, drawerError: null })
  }

  function beginDrawerEdit(card, field) {
    const kind = cardGroupId(card, state.groups)
    set({ drawerEdit: { card, field, rev: card.rev, value: card[field] ?? '', kind, initialGroup: kind }, drawerError: null })
  }

  function changeDrawerEdit(patch) {
    set({ drawerEdit: { ...state.drawerEdit, ...patch } })
  }

  function cancelDrawerEdit() {
    set({ drawerEdit: null, drawerError: null })
  }

  async function saveDrawerEdit() {
    const edit = state.drawerEdit
    if (!edit || state.busy) return
    const { card, field, value, kind } = edit
    const changes = {}
    if (field === 'title') {
      const title = value.trim()
      if (!title) return
      if (title !== card.title) changes.title = title
    } else {
      if (value !== (card.body ?? '')) changes.body = value
      if (kind !== edit.initialGroup) {
        changes.groupId = kind
        if (KIND_ORDER.includes(kind)) changes.kind = kind
      }
    }
    if (!Object.keys(changes).length) return cancelDrawerEdit()
    const version = navigationVersion
    const sameEditor = () => isCurrentDetail(version, card.id) &&
      state.drawerEdit?.card === card && state.drawerEdit.field === field
    try {
      const data = await send('update', { id: card.id, ...changes }, edit.rev)
      upsert(data.card)
      if (!sameEditor()) return
      if (state.drawerEdit === edit) cancelDrawerEdit()
      else changeDrawerEdit({ card: data.card, rev: data.card.rev })
    } catch (error) {
      const latest = error?.code === 'stale_revision' && error.data?.card
      if (latest) upsert(latest)
      if (!sameEditor()) return
      if (latest) changeDrawerEdit({ rev: latest.rev })
      set({ drawerError: messageOf(error) })
    }
  }

  function setThread(thread, allowInsert = false) {
    const existing = state.threads.find(item => item.id === thread.id)
    if ((!existing && !allowInsert) || !findCard(thread.cardId) || existing?.rev > thread.rev) return
    set({ threads: [thread, ...state.threads.filter((item) => item.id !== thread.id)] })
  }

  async function createIdeaNode(cardId, parentThreadId, title, nodeId) {
    const data = await send('createNode', { id: cardId, parentThreadId: parentThreadId ?? cardId, title, nodeId })
    setThread(data.thread, true)
    return data.thread
  }

  function applyBinding(data) {
    if (data?.card) upsert(data.card)
    if (data?.thread) setThread(data.thread, true)
  }

  async function chatWithNode(cardId, nodeId, message, isCurrent = () => true) {
    let data
    try {
      data = await api(API.discuss, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cardId, nodeId, message }),
      })
    } catch (error) {
      // A failed first prompt can still leave a valid, resumable native session.
      applyBinding(error.data)
      throw error
    }
    applyBinding(data)
    if (state.section === 'tree' && state.treeCardId === cardId && isCurrent()) {
      if (!openSession(data.sessionId)) throw new Error(state.drawerError)
    } else {
      showToast(tr('discussionStarted'), tr('openDiscussion'), () => openSession(data.sessionId))
    }
    return data
  }

  function reportThreadError(error, thread, version) {
    if (error?.data?.card?.id === thread.cardId) upsert(error.data.card)
    if (error?.data?.thread?.id === thread.id) setThread(error.data.thread)
    const reason = error?.data?.failedThreads?.find(failed => failed.id === thread.id)
    const message = reason?.code === 'workspace/session-active' ? tr('sessionRunning') :
      error?.code === 'stale_revision' ? tr('nodeChanged') : messageOf(error)
    if (isCurrentDetail(version, thread.cardId)) set({ drawerError: message })
    else showToast(message, null, null)
  }

  async function changeThreadStatus(thread, verb) {
    const version = navigationVersion
    if (isCurrentDetail(version, thread.cardId) && state.drawerError) set({ drawerError: null })
    const finishNavigation = verb === 'archiveThread' && thread.sessionId
      ? keepBoardOnArchive(clientServices, [thread.sessionId]) : undefined
    try {
      const data = await send(verb, { id: thread.id }, thread.rev)
      if (data?.thread?.id !== thread.id) throw new Error(tr('errIncompleteResponse'))
      setThread(data.thread)
      if (verb === 'archiveThread') {
        showToast(tr(thread.sessionId ? 'toastThreadArchived' : 'toastDraftArchived'), tr('undo'), () => changeThreadStatus(data.thread, 'restoreThread'))
      }
    } catch (error) {
      reportThreadError(error, thread, version)
      // A lost response or older host can leave a durable intent without a thread in the error.
      if (!error.data?.thread) void load({ background: true })
    } finally { finishNavigation?.() }
  }

  const nativeRestores = new Map()
  async function restoreNativeSession(thread) {
    const card = findCard(thread.cardId)
    const binding = getNodesFor(thread.cardId).find(node => node.id === thread.id)
    if (card?.status !== 'active' || card.pendingAction || !binding?.sessionId ||
      binding.sessionId !== thread.sessionId || binding.archivedAt) {
      throw new Error(tr('nativeRestoreUnavailable'))
    }
    const { sessionId } = binding
    if (nativeRestores.has(sessionId)) return nativeRestores.get(sessionId)
    if (!isSessionArchived(sessionId)) return
    const request = send('restoreNativeSession', { id: thread.id }, thread.rev).then(applyBinding).catch(error => {
      applyBinding(error.data)
      if (error.code === 'session_missing') throw new Error(tr('turnSessionMissing'))
      if (error.code === 'session_sync_failed') throw new Error(tr('nativeRestoreFailed'))
      if (error.code === 'stale_revision') throw new Error(tr('nodeChanged'))
      throw new Error(messageOf(error))
    })
    nativeRestores.set(sessionId, request)
    try { await request } finally { nativeRestores.delete(sessionId) }
  }

  function startFork(thread) {
    const blocked = forkBlockReason(thread, isSessionArchived(thread.sessionId))
    if (blocked) {
      set({ drawerError: tr(blocked) })
      return
    }
    set({ discussMode: 'fork', forkThreadId: thread.id, drawerError: null })
  }

  function cancelFork() {
    set({ discussMode: 'new', forkThreadId: null })
  }

  function startRename(thread) {
    set({ renamingThread: thread, renameDraft: thread.title, drawerError: null })
  }

  function cancelRename() {
    set({ renamingThread: null, renameDraft: '', drawerError: null })
  }

  async function saveRename() {
    const thread = state.renamingThread
    const draft = state.renameDraft
    const title = draft.trim()
    const version = navigationVersion
    if (!thread || !title || state.busy) return
    const sameEditor = () => isCurrentDetail(version, thread.cardId) && state.renamingThread === thread
    try {
      const data = await send('renameThread', { id: thread.id, title }, thread.rev)
      setThread(data.thread)
      if (!sameEditor()) return
      if (state.renameDraft === draft) cancelRename()
      else set({ renamingThread: data.thread, drawerError: null })
    } catch (error) {
      if (error.code === 'stale_revision' && error.data?.thread?.id === thread.id) {
        const latest = error.data.thread
        setThread(latest)
        if (sameEditor()) set({ renamingThread: latest, drawerError: tr('renameConflict').replace('{title}', () => latest.title) })
        return
      }
      reportThreadError(error, thread, version)
    }
  }

  function openSession(sessionId) {
    if (isSessionArchived(sessionId)) {
      set({ drawerError: tr('nativeSessionArchived') })
      return false
    }
    const ui = clientServices.uiWorkspace
    if (!ui) {
      set({ drawerError: tr('errNoSessionService') })
      return false
    }
    try {
      ui.openSession(sessionId)
      return true
    } catch (error) {
      set({ drawerError: String(error?.message ?? error) })
      return false
    }
  }

  function openProject(card) {
    // DSH openWorkspace starts or reuses a blank session. This entry is navigation only.
    const active = getThreadsFor(card.id).filter(thread => !thread.archivedAt && !pendingThreadAction(thread) && !isSessionArchived(thread.sessionId))
    const target = active.find(thread => thread.kind === 'root')
      ?? active.find(thread => thread.kind === 'discussion' && !thread.parentThreadId && !thread.parentSessionId)
      ?? active[0]
    if (target) openSession(target.sessionId)
    else set({ drawerError: tr('projectNoSession') })
  }

  const attemptKey = 'dsh-cardbench.discussion-attempt.v1'
  let drawerAttempts = []
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(attemptKey))
    drawerAttempts = Array.isArray(stored) ? stored : (stored?.id ? [stored] : [])
  }
  catch { /* The current tab still deduplicates in memory. */ }
  function saveAttempts() {
    try {
      if (drawerAttempts.length) window.sessionStorage.setItem(attemptKey, JSON.stringify(drawerAttempts))
      else window.sessionStorage.removeItem(attemptKey)
    } catch { /* Some embedded clients disable tab storage. */ }
  }
  function drawerRequestId(cardId, message, source) {
    const saved = drawerAttempts.find(a => a?.cardId === cardId && a.message === message && a.source === source)
    if (saved) return saved.id
    const id = newRequestId()
    drawerAttempts.push({ cardId, message, source, id })
    saveAttempts()
    return id
  }
  function forgetAttempt(id) {
    drawerAttempts = drawerAttempts.filter(a => a?.id !== id)
    saveAttempts()
  }
  async function submitDiscussion() {
    const card = findCard(state.openCardId)
    const draft = state.discussDraft
    const message = draft.trim()
    const version = navigationVersion
    const sourceThreadId = state.forkThreadId
    if (!card || card.status !== 'active' || card.pendingAction || card.pendingDiscussion || message.length === 0 || state.discussBusy) return
    const forking = state.discussMode === 'fork' && sourceThreadId !== null
    if (forking) {
      const source = getThreadsFor(card.id).find(thread => thread.id === sourceThreadId)
      const blocked = forkBlockReason(source, isSessionArchived(source?.sessionId))
      if (blocked) {
        set({ drawerError: tr(blocked) })
        return
      }
    }
    set({ discussBusy: true, drawerError: null })
    try {
      const operationId = drawerRequestId(card.id, message, sourceThreadId)
      const payload = { cardId: card.id, message, operationId }
      if (forking) payload.sourceThreadId = sourceThreadId
      const data = await api(API.discuss, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!data?.sessionId || typeof data.sessionId !== 'string') throw new Error(tr('errIncompleteResponse'))
      applyBinding(data)
      forgetAttempt(operationId)
      if (isCurrentDetail(version, card.id) && state.discussDraft === draft && state.forkThreadId === sourceThreadId) {
        set({ discussDraft: '', discussMode: 'new', forkThreadId: null })
        openSession(data.sessionId)
      } else {
        showToast(tr('discussionStarted'), tr('openDiscussion'), () => openSession(data.sessionId))
      }
    } catch (error) {
      applyBinding(error.data)
      if (isCurrentDetail(version, card.id)) set({ drawerError: messageOf(error) })
      else showToast(messageOf(error), null, null)
      if (error?.data?.sessionId) {
        const sessionId = error.data.sessionId
        showToast(tr('discussionStarted'), tr('openDiscussion'), () => {
          openSession(sessionId)
        })
      }
    } finally {
      set({ discussBusy: false })
    }
  }

  async function recoverDiscussion(card, recovery) {
    const pending = card.pendingDiscussion
    if (!pending || state.discussBusy) return
    set({ discussBusy: true, drawerError: null })
    try {
      const data = await api(API.discuss, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cardId: card.id, operationId: pending.operationId, recovery }),
      })
      if (data?.card?.id !== card.id || (recovery === 'resume' && typeof data.sessionId !== 'string')) {
        throw new Error(tr('errIncompleteResponse'))
      }
      applyBinding(data)
      forgetAttempt(pending.operationId)
      if (data.sessionId) showToast(tr('discussionRecovered'), tr('openDiscussion'), () => openSession(data.sessionId))
    } catch (error) {
      applyBinding(error.data)
      showToast(messageOf(error), null, null)
    } finally { set({ discussBusy: false }) }
  }

  async function changeNoteStatus(card, action) {
    if (state.busy || state.discussBusy) return
    const version = navigationVersion
    const noteErrors = { ...state.noteErrors }
    delete noteErrors[card.id]
    set({ noteErrors })
    const finishNavigation = action === 'archive'
      ? keepBoardOnArchive(clientServices, getThreadsFor(card.id).map(thread => thread.sessionId)) : undefined
    try {
      const data = await send(action, { id: card.id }, card.rev)
      upsert(data.card)
      const current = findCard(card.id)
      if (!current) return
      if (state.openCardId === card.id && state.boardStatus !== current.status) closeDrawer()
      if (action === 'archive') {
        showToast(tr('toastArchived'), tr('undo'), () => changeNoteStatus(data.card, 'restore'))
      } else {
        showToast(tr('toastRestored'), null, null)
      }
    } catch (error) {
      const current = error?.data?.card || card
      if (error?.data?.card) upsert(current)
      const failures = error?.data?.failedThreads || []
      const detail = failures.map((thread) => {
        const reason = thread.code === 'workspace/session-active'
          ? tr('sessionRunning')
          : thread.message || thread.code || tr('errGeneric')
        return `${thread.title || thread.sessionId} — ${reason}`
      }).join('\n')
      const message = error?.code === 'session_sync_failed'
        ? [tr('syncFailed'), detail || messageOf(error)].join('\n')
        : messageOf(error)
      // Undo can fail while the archived note is outside the current view.
      if (version === navigationVersion && state.boardStatus !== current.status) changeBoardStatus(current.status)
      set({ noteErrors: { ...state.noteErrors, [card.id]: message } })
    } finally { finishNavigation?.() }
  }
  return {
    changeView, changeBoardStatus, showBoard, openIdeaTree, leavePage,
    changeEdge,
    createIdeaNode, chatWithNode, readLatestTurn, getNodesFor, getSnapshot, set, useStore, load,
    planNodeDeletion, deleteNode,
    splitNote, focusComposer, createNote, findCard, openCard, moveCard,
    closeDrawer, beginDrawerEdit, changeDrawerEdit, cancelDrawerEdit, saveDrawerEdit,
    archiveThread: thread => changeThreadStatus(thread, 'archiveThread'),
    restoreThread: thread => changeThreadStatus(thread, 'restoreThread'),
    followSessionArchives, isSessionArchived, restoreNativeSession,
    startFork, cancelFork, startRename, cancelRename,
    saveRename, openSession, openProject, submitDiscussion, recoverDiscussion, changeNoteStatus,
    elements, KIND_ORDER, getThreadsFor, filterGroup, writeGroup, moveToGroup,
  }
}
