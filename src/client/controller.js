import { createTransport } from './transport.js'
import { newRequestId } from './request-id.js'
import { forkBlockReason } from './format.js'
import { keepBoardOnArchive, stopArchiveNavigation } from './archive-navigation.js'
import { archiveOutcomeFor, createArchiveRequests } from './archive-request.js'
import { createOperations } from './operations.js'
import { KINDS as KIND_ORDER, MAX_BODY, MAX_TITLE, ROUTES as API } from '../shared/protocol.js'
import { ALL_GROUPS, DEFAULT_GROUPS, cardGroupId } from '../shared/groups.js'
import { pendingThreadAction } from '../shared/thread-status.js'
import { buildNodeTree } from '../shared/node-tree.js'
import { reconcileRead } from './board-read.js'

const boardTables = ['cards', 'threads', 'groups', 'positions', 'edges', 'deletions']
const closedDetail = { openCardId: null, detailTab: 'overview', outlineTarget: null, canvasReturn: null, drawerEdit: null, drawerError: null }

/** Own the panel state and transport for one loaded DSH client. */
export function createBoardController(React, tr, clientServices) {

  const { api, messageOf, readBoard, readLatestTurn } = createTransport(tr)
  const archiveRequests = createArchiveRequests({ api, readBoard })

  // ---------------------------------------------------------------- store
  const viewKey = 'dsh-cardbench.view.v1'
  function readView() {
    try {
      const view = window.localStorage.getItem(viewKey)
      if (view === 'network') return 'canvas'
      return view === 'split' || view === 'canvas' ? view : 'grid'
    } catch {
      return 'grid'
    }
  }

  function changeView(view) {
    if (view === state.view) return
    if (!['grid', 'split', 'canvas'].includes(view)) return
    navigate({ view, canvasTarget: null, ...(view !== 'split' ? closedDetail : { canvasReturn: null }) })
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
  const wasNetwork = navigation?.view === 'network' || navigation?.section === 'tree'
  const savedView = ['grid', 'split', 'canvas'].includes(navigation?.view) ? navigation.view : readView()
  let state = {
    phase: 'idle',
    cards: [],
    threads: [],
    positions: [],
    edges: [],
    supportsEdgeTypes: false,
    deletions: [],
    deleteTarget: null,
    archivedSessionIds: new Set(),
    kinds: KIND_ORDER.slice(),
    groups: DEFAULT_GROUPS,
    groupFilter: ALL_GROUPS,
    boardStatus: !wasNetwork && navigation?.boardStatus === 'archived' ? 'archived' : 'active',
    canvasTarget: null,
    revealedCardId: null,
    outlineVisit: 0,
    view: wasNetwork ? 'canvas' : savedView,
    noteErrors: {},
    query: '',
    composer: '',
    composerKind: 'idea',
    ...closedDetail,
    discussDraft: '',
    operations: Object.freeze({}),
    archiveOperations: [],
    archiveChecks: Object.create(null),
    discussMode: 'new',
    forkThreadId: null,
    renamingThread: null,
    renameDraft: '',
    showArchivedThreads: false,
    error: null,
    toast: null,
  }

  function getSnapshot() {
    return state
  }

  function subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  let composerAttempt, disposed = false
  function set(patch) {
    if (disposed) return
    // Clearing the text explicitly abandons the original post, even if the user
    // types identical text next. Board refreshes never replace the composer text.
    if (patch.composer === '' && state.composer !== '') composerAttempt = undefined
    // An ETag describes the Host snapshot, not a locally amended set of rows.
    if (boardETag && boardTables.some(key => Object.hasOwn(patch, key) && patch[key] !== state[key])) boardETag = undefined
    // A reveal is a temporary exception to this particular canvas filter.
    const scopeChanged = state.revealedCardId && ['query', 'groupFilter', 'view', 'boardStatus']
      .some(key => Object.hasOwn(patch, key) && patch[key] !== state[key])
    state = { ...state, ...(scopeChanged ? { revealedCardId: null, canvasTarget: null } : {}), ...patch }
    for (const listener of [...listeners]) listener()
  }

  function useStore(select = getSnapshot) {
    const read = () => select(state)
    return React.useSyncExternalStore(subscribe, read, read)
  }

  const operations = createOperations(snapshot => set({ operations: snapshot }))
  const cardKey = id => 'card:' + id
  const remoteOperation = id => state.archiveOperations.find(operation => operation.cardId === id)
  const cardOperation = id => state.operations[cardKey(id)] ?? remoteOperation(id) ?? (Object.hasOwn(state.archiveChecks, id) ? state.archiveChecks[id] : undefined)
  const isCardBusy = id => Boolean(state.operations[cardKey(id)] || remoteOperation(id))
  const isComposerBusy = () => Boolean(state.operations.composer)
  const isGroupBusy = () => Boolean(state.operations.groups)

  function mayWriteCard(id, verb, token, nodeId, retryingArchive = false) {
    if (isCardBusy(id)) return false
    const checkpoint = state.archiveChecks[id]
    if (!retryingArchive && checkpoint && !['changed', 'missing'].includes(checkpoint.outcome) &&
        ['archive', 'restore', 'archiveThread', 'restoreThread', 'restoreNativeSession'].includes(verb)) {
      const target = archiveTargets.get(id)
      const row = target && archiveRow(target)
      // A persisted, interrupted node transition can be retried or reversed on
      // that same binding. Another node must not overwrite its recovery controls.
      if (checkpoint.outcome !== 'pending' || target?.kind !== 'thread' || !nodeId || nodeId !== row?.id ||
          target.record.sessionId !== row.sessionId || pendingThreadAction(row) !== target.action) return false
    }
    const deletion = state.deletions.find(plan => plan.cardId === id)
    if (deletion) return verb === 'deleteNode' && deletion.token === token
    const card = findCard(id)
    if (!card) return verb === 'deleteNode' && Boolean(token)
    if (card.pendingAction && card.pendingAction !== verb) return false
    if (card.status === 'archived' && verb !== 'restore' && verb !== 'deleteNode') return false
    return !card.pendingDiscussion || !['archive', 'restore', 'deleteNode', 'discuss'].includes(verb)
  }
  async function cardWrite(ids, verb, task, { required = false, nodeId, token } = {}) {
    if (ids.some(id => !mayWriteCard(id, verb, token))) {
      if (required) throw new Error(tr('operationUnavailable'))
      return
    }
    return operations.run(ids.map(cardKey), { verb, ...(nodeId ? { nodeId } : {}) }, task)
  }
  function activeNode(cardId, nodeId) {
    const row = getNodesFor(cardId).find(node => node.id === nodeId)
    return row ? !row.archivedAt && !pendingThreadAction(row) : nodeId === cardId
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
  let detailTabVersion = 0
  // The host unmounts the panel on navigation but keeps this controller and its drafts.
  function leavePage() {
    navigationVersion++
    stopArchiveNavigation(clientServices)
    if (state.deleteTarget) set({ deleteTarget: null })
  }

  function isCurrentDetail(version, cardId) {
    return version === navigationVersion && state.openCardId === cardId
  }

  function navigate(patch) {
    navigationVersion++
    set({ drawerError: null, ...patch })
    const { view, boardStatus } = state
    try {
      window.sessionStorage.setItem(navigationKey, JSON.stringify({ view, boardStatus }))
    } catch { /* Navigation remains available in memory. */ }
  }

  function openCanvas(cardId = null, nodeId = cardId) {
    const previous = state.canvasReturn
    let target = cardId ? { cardId, nodeId } : null
    if (previous && previous.cardId === cardId && previous.nodeId === nodeId) {
      // The canvas stays mounted beneath its drawer. A plain card opens in place without a camera snapshot.
      target = previous.canvasView ? previous : null
    }
    navigate({ ...closedDetail, view: 'canvas', boardStatus: 'active', revealedCardId: cardId,
      canvasTarget: target })
  }

  function changeBoardStatus(boardStatus) {
    navigate({ boardStatus, query: '', canvasTarget: null, ...closedDetail })
  }

  let toastTimer = null
  function showToast(message, actionLabel, action, cardId) {
    if (disposed) return
    if (toastTimer !== null) clearTimeout(toastTimer)
    set({ toast: { message, actionLabel, action, ...(cardId ? { cardId } : {}) } })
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

  function groupFilterState(id) {
    const composerKind = id === ALL_GROUPS ? cardGroupId({ kind: 'idea' }, state.groups) : id
    return { groupFilter: id, ...(state.composer.trim() ? {} : { composerKind }) }
  }

  function filterGroup(id) {
    set(groupFilterState(id))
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

  function hostArchives(data) {
    const next = (data.archiveOperations ?? []).map(row => {
      const previous = state.archiveOperations.find(op => op.cardId === row.cardId && op.nodeId === row.nodeId && op.verb === row.verb)
      return previous ?? Object.freeze({ ...row, phase: 'requesting' })
    })
    return next.length === state.archiveOperations.length && next.every((row, i) => row === state.archiveOperations[i])
      ? state.archiveOperations : next
  }

  let readOrder = 0, lastAcceptedRead = 0, archiveFacts = {}
  function acceptBoard(data, initial, etag, order) {
    if (!Array.isArray(data?.cards) || ['threads', 'groups', 'positions', 'edges', 'deletions', 'archiveOperations'].some(
      field => data[field] !== undefined && !Array.isArray(data[field]))) {
      throw new Error(tr('errBoardFormat'))
    }
    if (order < lastAcceptedRead) return
    lastAcceptedRead = order
    archiveFacts = { archiveOperations: data.archiveOperations, nativeArchiveStatus: data.nativeArchiveStatus }
    const mergedCards = reconcileRead(data.cards, initial.cards, state.cards)
    const cards = mergedCards === state.cards ? mergedCards : sortCards(mergedCards)
    const canCacheSnapshot = boardTables.every(key => initial[key] === state[key])
    const lostOpenCard = state.openCardId && !cards.some(card => card.id === state.openCardId)
    if (lostOpenCard) navigationVersion++
    set({
      phase: 'ready',
      ...(state.phase === 'error' ? { error: null } : {}),
      ...(lostOpenCard ? closedDetail : {}),
      cards,
      threads: reconcileRead(data.threads ?? [], initial.threads, state.threads),
      positions: reconcileRead(data.positions ?? [], initial.positions, state.positions),
      edges: reconcileRead(data.edges ?? [], initial.edges, state.edges),
      supportsEdgeTypes: Array.isArray(data.edgeTypes) && data.edgeTypes.includes('undirected'),
      deletions: data.deletions ?? [],
      archiveOperations: hostArchives(data),
      kinds: Array.isArray(data?.kinds) && data.kinds.length > 0 ? data.kinds : KIND_ORDER.slice(),
      ...groupState(reconcileRead(data.groups ?? DEFAULT_GROUPS, initial.groups, state.groups)),
    })
    boardETag = canCacheSnapshot ? etag : undefined
    for (const [id, target] of archiveTargets) {
      const outcome = archiveOutcomeFor(target, archiveRow(target), data)
      if (outcome === 'confirmed' || outcome === 'missing') rememberArchive(id, target)
      else if (outcome !== 'unknown' && outcome !== state.archiveChecks[id]?.outcome) rememberArchive(id, target, outcome)
    }
  }

  let latestRead = 0
  async function load({ background = false, signal } = {}) {
    if (background && state.phase === 'loading') return
    const request = ++latestRead
    const order = ++readOrder
    const initial = state
    if (!background) set({ phase: 'loading', error: null })
    try {
      const result = await readBoard(boardETag, signal)
      if (request !== latestRead || order < lastAcceptedRead || signal?.aborted) return
      if (result.unchanged) {
        if (state.phase !== 'ready') set({ phase: 'ready', error: null })
        return
      }
      acceptBoard(result.data, initial, result.etag, order)
    } catch (error) {
      if (request === latestRead && order >= lastAcceptedRead && !signal?.aborted && (!background || !state.cards.length)) {
        set({ phase: 'error', error: messageOf(error) })
      }
    }
  }

  function send(verb, payload, ifRev) {
    const body = { verb, payload, ifRev }
    return post(API.dispatch, body)
  }
  async function post(path, body) {
    const signal = operations.signal
    const result = await api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal })
    signal.throwIfAborted()
    return result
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
    lastAcceptedRead = ++readOrder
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
    await load({ background: true })
    return data
  }

  function mergePosition(position) {
    const prior = state.positions.find(record => record.id === position.id)
    if (!prior || prior.rev < position.rev) {
      set({ positions: [...state.positions.filter(record => record.id !== position.id), position] })
    }
  }

  function moveCard(id, x, y, ifRev) {
    return cardWrite([id], 'moveCard', () => placeCard(id, x, y, ifRev))
  }
  async function placeCard(id, x, y, ifRev) {
    try {
      const result = await send('moveCard', { id, x, y }, ifRev)
      if (result?.position?.id !== id || !Number.isInteger(result.position.rev)) throw new Error(tr('errIncompleteResponse'))
      mergePosition(result.position)
    } catch (error) {
      if (error.data?.position?.id === id) mergePosition(error.data.position)
      else void load({ background: true })
      showToast(error.code === 'stale_revision' ? tr('canvasConflict') : messageOf(error), null, null)
    }
  }

  async function changeEdge(verb, a, b, expectedRev, directed) {
    const same = (p, q) => p.cardId === q.cardId && p.nodeId === q.nodeId
    const prior = state.edges.find(edge => edge.directed === directed && (
      (same(edge.a, a) && same(edge.b, b)) || (!directed && same(edge.a, b) && same(edge.b, a))))
    function accept(edge) {
      if (!edge || state.edges.some(row => row.id === edge.id && row.rev >= edge.rev)) return
      set({ edges: [...state.edges.filter(row => row.id !== edge.id), edge] })
    }
    try {
      const result = await send(verb, { a, b, directed }, expectedRev ?? prior?.rev ?? 0)
      if (!result?.ok || typeof result.changed !== 'boolean' || !Object.hasOwn(result, 'edge') ||
        (result.changed && !Number.isSafeInteger(result.edge?.rev))) throw new Error(tr('errIncompleteResponse'))
      if (result.edge && result.edge.directed !== directed) {
        void load({ background: true })
        throw new Error(tr('netUpdateHost'))
      }
      accept(result.edge)
      return result
    } catch (error) {
      accept(error.data?.edge)
      if (error.code === 'edge_type_conflict') {
        for (const conflict of error.data.conflicts ?? []) accept(conflict)
        // The opposing writer may also have removed a previously visible direction.
        void load({ background: true })
        showToast(tr(directed ? 'netTypeConflictDirected' : 'netTypeConflictUndirected'))
      } else {
        showToast(messageOf(error))
      }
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
    if (!title || sizeError) return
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
  const trees = new WeakMap()
  function indexThreads() {
    if (indexedThreads !== state.threads) {
      const previous = threadsByCard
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
      for (const [cardId, rows] of threadsByCard) {
        const old = previous?.get(cardId)
        if (old?.length === rows.length && rows.every((row, i) => row === old[i])) threadsByCard.set(cardId, old)
      }
      indexedThreads = state.threads
    }
  }

  const emptyThreads = Object.freeze([])
  function getNodesFor(cardId) {
    indexThreads()
    return threadsByCard.get(cardId) ?? emptyThreads
  }
  function getBoardTree(card, rows = getNodesFor(card.id)) {
    const cached = trees.get(card)
    if (cached?.rows === rows) return cached.tree
    const tree = buildNodeTree(card, rows)
    trees.set(card, { rows, tree })
    return tree
  }
  function getThreadsFor(cardId) {
    indexThreads()
    return sessionsByCard.get(cardId) ?? emptyThreads
  }

  function openCard(cardId, outlineTarget = null, canvasView = null) {
    const card = findCard(cardId)
    if (!card) return
    navigate({
      boardStatus: card.status, canvasTarget: null,
      canvasReturn: state.view === 'canvas' ? { cardId, nodeId: outlineTarget?.nodeId ?? cardId, canvasView } : null,
      ...(outlineTarget && state.view !== 'canvas' && state.groupFilter !== ALL_GROUPS && state.groupFilter !== cardGroupId(card, state.groups)
        ? groupFilterState(ALL_GROUPS) : {}),
      openCardId: cardId,
      outlineTarget,
      outlineVisit: outlineTarget ? state.outlineVisit + 1 : state.outlineVisit,
      detailTab: outlineTarget || (state.view === 'split' && state.detailTab === 'outline') ? 'outline' : 'overview',
      drawerEdit: null,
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
    set(closedDetail)
  }

  function changeDetailTab(tab) {
    if (tab === state.detailTab || (tab !== 'overview' && tab !== 'outline')) return
    detailTabVersion++
    set({ detailTab: tab })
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
    if (!edit) return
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
    const version = navigationVersion
    const tabVersion = detailTabVersion
    let data
    try {
      data = await post(API.discuss, { cardId, nodeId, message })
    } catch (error) {
      // A failed first prompt can still leave a valid, resumable native session.
      applyBinding(error.data)
      throw error
    }
    applyBinding(data)
    if (isCurrentDetail(version, cardId) && tabVersion === detailTabVersion && isCurrent()) {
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

  const archiveTargets = new Map()
  function rememberArchive(id, target, outcome) {
    const archiveChecks = Object.assign(Object.create(null), state.archiveChecks)
    if (outcome) {
      archiveTargets.set(id, target)
      archiveChecks[id] = Object.freeze({ ...archiveDetails(target), cardId: id, phase: 'unknown', outcome })
    } else {
      archiveTargets.delete(id)
      delete archiveChecks[id]
    }
    set({ archiveChecks })
  }

  function archiveDetails({ kind, record, action }) {
    if (kind === 'card') return { verb: action }
    return { verb: kind === 'native' ? 'restoreNativeSession' : action + 'Thread', nodeId: record.id }
  }
  function archiveRow(target) {
    return target.kind === 'card' ? findCard(target.record.id) :
      getNodesFor(target.record.cardId).find(thread => thread.id === target.record.id)
  }
  function reportArchiveError(error, target, version) {
    const { kind, record } = target
    if (kind === 'thread') {
      if (version === navigationVersion && archiveRow(target)) return reportThreadError(error, record, version)
      if (error.data?.thread?.id === record.id) setThread(error.data.thread)
      if (error.data?.card?.id === record.cardId) upsert(error.data.card)
      return
    }
    if (kind === 'native') {
      if (error.data?.thread?.id === record.id) setThread(error.data.thread)
      if (error.code === 'session_missing') throw new Error(tr('turnSessionMissing'))
      if (error.code === 'session_sync_failed') throw new Error(tr('nativeRestoreFailed'))
      if (error.code === 'stale_revision') throw new Error(tr('nodeChanged'))
      throw error
    }
    if (error.data?.card) upsert(error.data.card)
    if (!findCard(record.id)) return
    const failures = error.data?.failedThreads || []
    const detail = failures.map(row => row.title + ' — ' + (row.code === 'workspace/session-active' ? tr('sessionRunning') : row.message || tr('errGeneric'))).join('\n')
    const message = error.code === 'session_sync_failed' ? [tr('syncFailed'), detail || messageOf(error)].join('\n') : messageOf(error)
    set({ noteErrors: { ...state.noteErrors, [record.id]: message } })
  }

  async function observeArchive(target, handle, checking) {
    const { kind, record, action } = target
    const cardId = kind === 'card' ? record.id : record.cardId
    const version = navigationVersion
    let initial = state, order = checking ? ++readOrder : 0
    function beginCheck() {
      initial = state
      order = ++readOrder
      handle.setPhase('confirming')
    }
    const ids = kind === 'card' ? getThreadsFor(cardId).map(row => row.sessionId) : [record.sessionId].filter(Boolean)
    const stopNavigation = !checking && action === 'archive' ? keepBoardOnArchive(clientServices, ids) : undefined
    try {
      const result = checking ? await archiveRequests.check(target, handle) : await archiveRequests.run(target, {
        ...handle, onChecking: beginCheck, onWriteEnd: confirmed => stopNavigation?.(!confirmed),
      })
      if (handle.signal.aborted || result.outcome === 'cancelled') return
      const superseded = result.snapshot && order < lastAcceptedRead
      if (result.snapshot && !superseded) acceptBoard(result.snapshot, initial, undefined, order)
      const current = archiveRow(target)
      // A newer local snapshot may already contain a later external restore,
      // deletion, or a promoted binding. Its state wins over an older receipt.
      if (!current || current.cardId !== record.cardId || (kind !== 'card' && current.sessionId !== record.sessionId)) {
        rememberArchive(cardId, target)
        return
      }
      if (superseded || (result.row && current.rev > result.row.rev)) {
        const observed = archiveOutcomeFor(target, current, archiveFacts)
        rememberArchive(cardId, target, observed === 'confirmed' ? undefined : observed)
        return
      }
      if (result.row && !result.snapshot) {
        if (kind === 'card') upsert(result.row)
        else setThread(result.row)
      }
      if (result.outcome !== 'confirmed') {
        rememberArchive(cardId, target, result.outcome)
        return
      }
      rememberArchive(cardId, target)
      if (version !== navigationVersion) return
      if (kind === 'card') {
        if (state.openCardId === cardId && state.boardStatus !== result.row.status) closeDrawer()
        if (action === 'archive') showToast(tr('toastArchived'), tr('undo'), () => changeNoteStatus(result.row, 'restore'), cardId)
        else showToast(tr('toastRestored'), null, null)
      } else if (kind === 'thread' && action === 'archive') {
        showToast(tr(record.sessionId ? 'toastThreadArchived' : 'toastDraftArchived'), tr('undo'), () => changeThreadStatus(result.row, 'restoreThread'), cardId)
      }
    } catch (error) {
      if (!handle.signal.aborted) reportArchiveError(error, target, version)
    }
  }

  async function startArchive(target, retrying = false) {
    const { kind, record, action } = target
    const id = kind === 'card' ? record.id : record.cardId
    const details = archiveDetails(target)
    const current = archiveRow(target)
    if (!current || !mayWriteCard(id, details.verb, undefined, details.nodeId, retrying)) return
    if (kind !== 'card' && current.sessionId !== record.sessionId) return
    if (kind === 'thread' && action === 'archive' && findCard(id).pendingDiscussion?.nodeId === record.id) return
    if (kind === 'native') {
      if (!current.sessionId || current.archivedAt && !pendingThreadAction(current)) throw new Error(tr('nativeRestoreUnavailable'))
      if (!retrying && !isSessionArchived(current.sessionId)) return
    }
    return operations.run([cardKey(id)], details, handle => {
      if (state.noteErrors[id]) {
        const noteErrors = { ...state.noteErrors }
        delete noteErrors[id]
        set({ noteErrors })
      }
      if (state.drawerError && state.openCardId === id) set({ drawerError: null })
      if (archiveTargets.has(id)) rememberArchive(id, target)
      return observeArchive(target, handle, false)
    })
  }

  function checkArchive(id) {
    const target = archiveTargets.get(id)
    if (!target || state.operations[cardKey(id)]) return
    return operations.run([cardKey(id)], { ...archiveDetails(target), phase: 'confirming' }, handle => observeArchive(target, handle, true))
  }
  async function retryArchive(id) {
    const target = archiveTargets.get(id)
    if (!target || !['unchanged', 'pending', 'unknown'].includes(state.archiveChecks[id]?.outcome)) return
    if (isCardBusy(id)) return
    if (target.kind === 'native' && !isSessionArchived(target.record.sessionId)) {
      // The UI workspace feed can lag the Host. Recheck this binding before an
      // explicit retry when the feed says it is already restored.
      await checkArchive(id)
      if (archiveTargets.get(id) !== target || state.archiveChecks[id]?.outcome !== 'unchanged') return
    }
    const record = archiveRow(target)
    if (record && record.sessionId === target.record.sessionId) return startArchive({ ...target, record }, true)
  }
  const changeNoteStatus = (card, action) => startArchive({ kind: 'card', record: card, action })
  const changeThreadStatus = (thread, verb) => startArchive({ kind: 'thread', record: thread, action: verb === 'archiveThread' ? 'archive' : 'restore' })
  const restoreNativeSession = thread => startArchive({ kind: 'native', record: thread, action: 'restore' })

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
    if (!thread || !title) return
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
    const tabVersion = detailTabVersion
    const sourceThreadId = state.forkThreadId
    if (!card || !message) return
    const forking = state.discussMode === 'fork' && sourceThreadId !== null
    if (forking) {
      const source = getThreadsFor(card.id).find(thread => thread.id === sourceThreadId)
      const blocked = forkBlockReason(source, isSessionArchived(source?.sessionId))
      if (blocked) {
        set({ drawerError: tr(blocked) })
        return
      }
    }
    set({ drawerError: null })
    try {
      const operationId = drawerRequestId(card.id, message, sourceThreadId)
      const payload = { cardId: card.id, message, operationId }
      if (forking) payload.sourceThreadId = sourceThreadId
      const data = await post(API.discuss, payload)
      if (!data?.sessionId || typeof data.sessionId !== 'string') throw new Error(tr('errIncompleteResponse'))
      applyBinding(data)
      forgetAttempt(operationId)
      if (isCurrentDetail(version, card.id) && state.discussDraft === draft && state.forkThreadId === sourceThreadId) {
        set({ discussDraft: '', discussMode: 'new', forkThreadId: null })
        if (detailTabVersion === tabVersion) {
          openSession(data.sessionId)
          return
        }
      }
      showToast(tr('discussionStarted'), tr('openDiscussion'), () => openSession(data.sessionId))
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
    }
  }

  async function recoverDiscussion(card, recovery) {
    const pending = card.pendingDiscussion
    if (!pending || findCard(card.id)?.pendingDiscussion?.operationId !== pending.operationId) return
    set({ drawerError: null })
    try {
      const data = await post(API.discuss, { cardId: card.id, operationId: pending.operationId, recovery })
      if (data?.card?.id !== card.id || (recovery === 'resume' && typeof data.sessionId !== 'string')) {
        throw new Error(tr('errIncompleteResponse'))
      }
      applyBinding(data)
      forgetAttempt(pending.operationId)
      if (data.sessionId) showToast(tr('discussionRecovered'), tr('openDiscussion'), () => openSession(data.sessionId))
    } catch (error) {
      applyBinding(error.data)
      showToast(messageOf(error), null, null)
    }
  }

  function disposeOperations() {
    if (disposed) return
    archiveTargets.clear()
    set({ archiveChecks: Object.create(null), archiveOperations: [] })
    operations.dispose()
    disposed = true
    clearTimeout(toastTimer)
    stopArchiveNavigation(clientServices)
  }
  return {
    getSnapshot, useStore, set, load, getNodesFor, getThreadsFor, getBoardTree, findCard, readLatestTurn,
    changeView, changeBoardStatus, openCanvas, leavePage, openCard, closeDrawer, changeDetailTab,
    openSession, openProject, followSessionArchives, isSessionArchived, filterGroup,
    elements, KIND_ORDER, splitNote, focusComposer, beginDrawerEdit, changeDrawerEdit, cancelDrawerEdit,
    startFork, cancelFork, startRename, cancelRename, planNodeDeletion,
    cardOperation, isCardBusy, isComposerBusy, isGroupBusy, mayWriteCard, disposeOperations,
    changeNoteStatus, checkArchive, retryArchive, restoreNativeSession, moveCard,
    archiveThread: thread => changeThreadStatus(thread, 'archiveThread'),
    restoreThread: thread => changeThreadStatus(thread, 'restoreThread'),

    createNote() {
      return operations.run(['composer'], { verb: 'create' }, createNote)
    },
    async writeGroup(verb, payload, ifRev) {
      if (isGroupBusy()) throw new Error(tr('operationUnavailable'))
      return operations.run(['groups'], { verb }, () => writeGroup(verb, payload, ifRev))
    },
    moveToGroup(card, groupId) {
      return cardWrite([card.id], 'update', () => moveToGroup(card, groupId), { required: true })
    },
    saveDrawerEdit() {
      return cardWrite([state.drawerEdit?.card.id], 'update', saveDrawerEdit)
    },
    saveRename() {
      const thread = state.renamingThread
      if (!thread || !activeNode(thread.cardId, thread.id)) return
      return cardWrite([thread.cardId], 'renameThread', saveRename, { nodeId: thread.id })
    },
    async createIdeaNode(cardId, parent, title, nodeId) {
      const parentId = parent ?? cardId
      if (!activeNode(cardId, parentId)) throw new Error(tr('operationUnavailable'))
      return cardWrite([cardId], 'createNode', () => createIdeaNode(cardId, parentId, title, nodeId), {
        required: true, nodeId: parentId,
      })
    },
    async chatWithNode(cardId, nodeId, message, isCurrent) {
      if (!activeNode(cardId, nodeId)) throw new Error(tr('operationUnavailable'))
      return cardWrite([cardId], 'discuss', () => chatWithNode(cardId, nodeId, message, isCurrent), { required: true, nodeId })
    },
    submitDiscussion() {
      return cardWrite([state.openCardId], 'discuss', submitDiscussion)
    },
    recoverDiscussion(card, recovery) {
      return cardWrite([card.id], 'recoverDiscussion', () => recoverDiscussion(card, recovery))
    },
    deleteNode(plan) {
      return cardWrite([plan.cardId], 'deleteNode', () => deleteNode(plan), {
        required: true, nodeId: plan.nodeId, token: plan.token,
      })
    },
    async changeEdge(verb, a, b, expectedRev, directed = true) {
      if (!state.supportsEdgeTypes) {
        showToast(tr('netUpdateHost'))
        return null
      }
      if (!activeNode(a.cardId, a.nodeId) || !activeNode(b.cardId, b.nodeId)) return null
      return cardWrite([a.cardId, b.cardId], verb, () => changeEdge(verb, a, b, expectedRev, directed))
    },
  }
}
