import { createTransport } from './transport.js'
import { newRequestId } from './request-id.js'
import { keepBoardOnArchive } from './archive-navigation.js'
import { KINDS as KIND_ORDER, MAX_BODY, MAX_TITLE, ROUTES as API } from '../shared/protocol.js'
import { truncate } from '../shared/text.js'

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
      return window.localStorage.getItem(viewKey) === 'split' ? 'split' : 'grid'
    } catch {
      return 'grid'
    }
  }

  function changeView(view) {
    if (view === state.view) return
    if (view === 'grid') closeDrawer()
    set({ view })
    try {
      window.localStorage.setItem(viewKey, view)
    } catch {
      /* The in-memory choice survives panel switches when storage is unavailable. */
    }
  }

  const listeners = new Set()
  const navigationKey = 'dsh-cardbench.navigation.v1'
  let navigation
  try {
    navigation = JSON.parse(window.sessionStorage.getItem(navigationKey))
  } catch { /* Some DSH clients disable browser storage. */ }
  let state = {
    phase: 'idle',
    cards: [],
    threads: [],
    archivedSessionIds: new Set(),
    kinds: KIND_ORDER.slice(),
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
    renamingThreadId: null,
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

  function set(patch) {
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
      return snapshot.archivedSessionIds.includes(sessionId)
    }
    return state.archivedSessionIds.has(sessionId)
  }

  let navigationVersion = 0
  // The host unmounts the panel on navigation but keeps this controller and its drafts.
  function leavePage() {
    navigationVersion++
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

  function upsert(card) {
    if (findCard(card.id)?.rev > card.rev) return
    set({ cards: sortCards([card, ...state.cards.filter((item) => item.id !== card.id)]) })
  }

  let latestRead = 0
  let boardETag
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
      if (!Array.isArray(data?.cards) || (data.threads !== undefined && !Array.isArray(data.threads))) {
        throw new Error(tr('errBoardFormat'))
      }
      boardETag = result.etag
      set({
        phase: 'ready',
        ...(state.phase === 'error' ? { error: null } : {}),
        cards: sortCards(reconcileRead(data.cards, initial.cards, state.cards)),
        threads: reconcileRead(data.threads ?? [], initial.threads, state.threads),
        kinds: Array.isArray(data?.kinds) && data.kinds.length > 0 ? data.kinds : KIND_ORDER.slice(),
      })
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

  // ---------------------------------------------------------------- actions
  /** First line is the title; the rest is the body — one box, one gesture. */
  function splitNote(text) {
    const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
    const title = truncate((lines.shift() ?? '').trim(), MAX_TITLE, { ellipsis: false })
    const body = truncate(lines.join('\n').replace(/^\n+/, ''), MAX_BODY, { ellipsis: false })
    return { title, body }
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
    const { title, body } = splitNote(draft)
    if (title.length === 0 || state.busy) return
    try {
      const data = await send('create', { title, body, kind })
      upsert(data.card)
      if (state.composer !== draft || state.composerKind !== kind) return
      set({ composer: '', error: null })
      if (version !== navigationVersion || focus !== globalThis.document?.activeElement) return
      try {
        if (elements.board) elements.board.scrollTop = 0
      } catch {
        /* scrolling is best-effort */
      }
      focusComposer()
    } catch (error) {
      set({ error: messageOf(error) })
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
      renamingThreadId: null,
      renameDraft: '',
      showArchivedThreads: false,
    })
  }

  function closeDrawer() {
    navigationVersion++
    set({ openCardId: null, drawerEdit: null, drawerError: null })
  }

  function beginDrawerEdit(card, field) {
    set({ drawerEdit: { card, field, rev: card.rev, value: card[field] ?? '', kind: card.kind }, drawerError: null })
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
      if (kind !== card.kind) changes.kind = kind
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

  function setThread(thread) {
    if (state.threads.find((item) => item.id === thread.id)?.rev > thread.rev) return
    set({ threads: [thread, ...state.threads.filter((item) => item.id !== thread.id)] })
  }

  async function createIdeaNode(cardId, parentThreadId, title, nodeId) {
    const data = await send('createNode', { id: cardId, parentThreadId: parentThreadId ?? cardId, title, nodeId })
    setThread(data.thread)
    return data.thread
  }

  function applyBinding(data) {
    if (data?.card) upsert(data.card)
    if (data?.thread) setThread(data.thread)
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
    if (error?.data?.thread?.id === thread.id) setThread(error.data.thread)
    const reason = error?.data?.failedThreads?.find(failed => failed.id === thread.id)
    const message = reason?.code === 'workspace/session-active' ? tr('sessionRunning') : messageOf(error)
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
      setThread(data.thread)
      if (verb === 'archiveThread') {
        showToast(tr(thread.sessionId ? 'toastThreadArchived' : 'toastDraftArchived'), tr('undo'), () => changeThreadStatus(data.thread, 'restoreThread'))
      }
    } catch (error) {
      reportThreadError(error, thread, version)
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
    const request = send('restoreNativeSession', { id: thread.id }, thread.rev).catch(error => {
      if (error.data?.card || error.data?.thread) void load({ background: true })
      if (error.code === 'session_missing') throw new Error(tr('turnSessionMissing'))
      if (error.code === 'session_sync_failed') throw new Error(tr('nativeRestoreFailed'))
      throw new Error(messageOf(error))
    })
    nativeRestores.set(sessionId, request)
    try { await request } finally { nativeRestores.delete(sessionId) }
  }

  function startFork(thread) {
    if (isSessionArchived(thread.sessionId)) {
      set({ drawerError: tr('forkSourceArchived') })
      return
    }
    set({ discussMode: 'fork', forkThreadId: thread.id, drawerError: null })
  }

  function cancelFork() {
    set({ discussMode: 'new', forkThreadId: null })
  }

  function startRename(thread) {
    set({ renamingThreadId: thread.id, renameDraft: thread.title, drawerError: null })
  }

  function cancelRename() {
    set({ renamingThreadId: null, renameDraft: '' })
  }

  async function saveRename(thread) {
    const draft = state.renameDraft
    const title = draft.trim()
    const version = navigationVersion
    if (title.length === 0 || state.busy || state.renamingThreadId !== thread.id) return
    try {
      const data = await send('renameThread', { id: thread.id, title }, thread.rev)
      setThread(data.thread)
      if (isCurrentDetail(version, thread.cardId) && state.renamingThreadId === thread.id && state.renameDraft === draft) {
        cancelRename()
      }
    } catch (error) {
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
    const active = getThreadsFor(card.id).filter(thread => !thread.archivedAt && !isSessionArchived(thread.sessionId))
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
    if (forking && isSessionArchived(getThreadsFor(card.id).find(thread => thread.id === sourceThreadId)?.sessionId)) {
      set({ drawerError: tr('forkSourceArchived') })
      return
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
      if (state.openCardId === card.id && state.boardStatus !== findCard(card.id).status) closeDrawer()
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
    createIdeaNode, chatWithNode, readLatestTurn, getNodesFor, getSnapshot, set, useStore, load,
    splitNote, focusComposer, createNote, findCard, openCard,
    closeDrawer, beginDrawerEdit, changeDrawerEdit, cancelDrawerEdit, saveDrawerEdit,
    archiveThread: thread => changeThreadStatus(thread, 'archiveThread'),
    restoreThread: thread => changeThreadStatus(thread, 'restoreThread'),
    followSessionArchives, isSessionArchived, restoreNativeSession,
    startFork, cancelFork, startRename, cancelRename,
    saveRename, openSession, openProject, submitDiscussion, recoverDiscussion, changeNoteStatus,
    elements, KIND_ORDER, getThreadsFor,
  }
}
