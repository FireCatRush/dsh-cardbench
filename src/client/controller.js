import { createTransport } from './transport.js'
import { KINDS as KIND_ORDER, ROUTES as API } from '../shared/protocol.js'

/** Own the panel state and transport for one loaded DSH client. */
export function createBoardController(React, tr, clientServices) {

  const { api, messageOf } = createTransport(tr)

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
    drawerEditing: false,
    drawerDraft: '',
    drawerKind: 'idea',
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

  function useStore() {
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  }

  function navigate(patch) {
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
    navigate({ section: 'tree', treeCardId: root?.id ?? null, openCardId: null, drawerEditing: false })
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

  async function load() {
    set({ phase: 'loading', error: null })
    try {
      const data = await api(API.cards, { cache: 'no-store' })
      set({
        phase: 'ready',
        cards: sortCards(Array.isArray(data?.cards) ? data.cards : []),
        threads: Array.isArray(data?.threads) ? data.threads : [],
        kinds: Array.isArray(data?.kinds) && data.kinds.length > 0 ? data.kinds : KIND_ORDER.slice(),
        error: null,
      })
    } catch (error) {
      set({ phase: 'error', error: messageOf(error) })
    }
  }

  async function send(verb, payload, ifRev) {
    set({ busy: true })
    try {
      const body = { verb, payload }
      if (ifRev !== undefined) body.ifRev = ifRev
      return await api(API.dispatch, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    } finally {
      set({ busy: false })
    }
  }

  // ---------------------------------------------------------------- actions
  /** First line is the title; the rest is the body — one box, one gesture. */
  function splitNote(text) {
    const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
    const title = (lines.shift() ?? '').trim().slice(0, 200)
    const body = lines.join('\n').replace(/^\n+/, '').slice(0, 4000)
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
    const { title, body } = splitNote(state.composer)
    if (title.length === 0) return
    try {
      const data = await send('create', { title, body, kind: state.composerKind })
      upsert(data.card)
      set({ composer: '', error: null })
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
    set({
      openCardId: cardId,
      drawerEditing: false,
      drawerDraft: '',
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
    set({ openCardId: null, drawerEditing: false, drawerDraft: '', drawerError: null })
  }

  function beginDrawerEdit(card) {
    set({
      drawerEditing: true,
      drawerDraft: card.body ? `${card.title}\n${card.body}` : card.title,
      drawerKind: card.kind,
      drawerError: null,
    })
  }

  function cancelDrawerEdit() {
    set({ drawerEditing: false, drawerDraft: '', drawerError: null })
  }

  async function saveDrawerEdit(card) {
    const { title, body } = splitNote(state.drawerDraft)
    if (title.length === 0) return
    try {
      const data = await send('update', { id: card.id, title, body, kind: state.drawerKind }, card.rev)
      upsert(data.card)
      if (state.openCardId === card.id) set({ drawerEditing: false, drawerDraft: '', drawerError: null })
    } catch (error) {
      if (error?.code === 'stale_revision' && error.data?.card) upsert(error.data.card)
      if (state.openCardId === card.id) set({ drawerError: messageOf(error) })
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

  async function readLatestTurn(cardId, nodeId, signal) {
    const query = new URLSearchParams({ cardId, nodeId })
    const result = await api(API.latestTurn + '?' + query, { cache: 'no-store', signal })
    if (!result?.ok || !['turn', 'empty', 'unbound'].includes(result.state)) {
      const error = new Error(tr('errGeneric'))
      error.code = 'history_invalid'
      throw error
    }
    return result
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

  async function archiveThread(thread) {
    try {
      const data = await send('archiveThread', { id: thread.id }, thread.rev)
      setThread(data.thread)
      showToast(tr('toastThreadArchived'), tr('undo'), () => restoreThread(data.thread))
    } catch (error) {
      if (error?.code === 'stale_revision' && error.data?.thread) setThread(error.data.thread)
      set({ drawerError: messageOf(error) })
    }
  }

  async function restoreThread(thread) {
    try {
      const data = await send('restoreThread', { id: thread.id }, thread.rev)
      setThread(data.thread)
    } catch (error) {
      if (error?.code === 'stale_revision' && error.data?.thread) setThread(error.data.thread)
      set({ drawerError: messageOf(error) })
    }
  }

  function startFork(thread) {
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
    const title = state.renameDraft.trim()
    if (title.length === 0) return
    try {
      const data = await send('renameThread', { id: thread.id, title }, thread.rev)
      setThread(data.thread)
      set({ renamingThreadId: null, renameDraft: '' })
    } catch (error) {
      if (error?.code === 'stale_revision' && error.data?.thread) setThread(error.data.thread)
      set({ drawerError: messageOf(error) })
    }
  }

  function openSession(sessionId) {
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

  async function openProject(card) {
    const workspaces = clientServices.workspaces
    const ui = clientServices.uiWorkspace
    if (!workspaces || !ui) {
      set({ drawerError: tr('errNoSessionService') })
      return
    }
    if (!card.projectPath) return
    try {
      const view = await workspaces.create({ path: card.projectPath })
      ui.openWorkspace(view.workspaceId)
    } catch (error) {
      set({ drawerError: String(error?.message ?? error) })
    }
  }

  async function submitDiscussion() {
    const card = findCard(state.openCardId)
    const message = state.discussDraft.trim()
    if (!card || card.status !== 'active' || card.pendingAction || message.length === 0 || state.discussBusy) return
    const forking = state.discussMode === 'fork' && state.forkThreadId !== null
    set({ discussBusy: true, drawerError: null })
    try {
      const payload = { cardId: card.id, message }
      if (forking) payload.sourceThreadId = state.forkThreadId
      const data = await api(API.discuss, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      applyBinding(data)
      if (state.openCardId === card.id) {
        set({ discussDraft: '', discussMode: 'new', forkThreadId: null })
        openSession(data.sessionId)
      } else {
        showToast(tr('discussionStarted'), tr('openDiscussion'), () => openSession(data.sessionId))
      }
    } catch (error) {
      applyBinding(error.data)
      if (state.openCardId === card.id) set({ drawerError: messageOf(error) })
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

  async function changeNoteStatus(card, action) {
    if (state.busy || state.discussBusy) return
    const noteErrors = { ...state.noteErrors }
    delete noteErrors[card.id]
    set({ noteErrors })
    try {
      const data = await send(action, { id: card.id }, card.rev)
      upsert(data.card)
      if (state.openCardId === card.id) closeDrawer()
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
      if (state.boardStatus !== current.status) {
        closeDrawer()
        changeBoardStatus(current.status)
      }
      set({ noteErrors: { ...state.noteErrors, [card.id]: message } })
    }
  }
  return {
    changeView, changeBoardStatus, showBoard, openIdeaTree,
    createIdeaNode, chatWithNode, readLatestTurn, getNodesFor, getSnapshot, set, useStore, load,
    splitNote, focusComposer, createNote, findCard, openCard,
    closeDrawer, beginDrawerEdit, cancelDrawerEdit, saveDrawerEdit, archiveThread,
    restoreThread, startFork, cancelFork, startRename, cancelRename,
    saveRename, openSession, openProject, submitDiscussion, changeNoteStatus,
    elements, KIND_ORDER, getThreadsFor,
  }
}
