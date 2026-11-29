/**
 * Cardbench · Client half (v0 whiteboard).
 *
 * Contract (verified on 0.2.2-rc.5, docs/05 P01/P02):
 *   - register a lazy factory whose id equals the package name,
 *   - `return { inject, apply }` — never touch `module.exports`,
 *   - every seat registers on its own so one failure cannot hide the others,
 *   - only `require('react')`; Harness Client packages are forbidden.
 *
 * State: the page is a keyed `main` slot, so switching panels unmounts it and
 * React `useState` would lose drafts. All user-visible state (composer text,
 * search, edit draft) therefore lives in this module-level store; cards are
 * authoritative on the Host.
 */

window.__ModuleLoader__.load({
  id: 'dsh-cardbench',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'cardbench'
    const PANEL_ID = 'cardbench'
    const API = {
      cards: '/api/cardbench/cards',
      dispatch: '/api/cardbench/dispatch',
      discuss: '/api/cardbench/discuss',
    }
    const KIND_ORDER = ['idea', 'reminder', 'reference']

    /** Set by `apply`; falls back to the key so a missing dictionary never throws. */
    let translate = (key) => key
    function tr(key) {
      try {
        const value = translate(key)
        return typeof value === 'string' ? value : key
      } catch {
        return key
      }
    }

    // ---------------------------------------------------------------- store
    const listeners = new Set()
    let state = {
      phase: 'idle',
      cards: [],
      threads: [],
      kinds: KIND_ORDER.slice(),
      boardStatus: 'active',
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
    async function api(path, options) {
      let response
      try {
        response = await fetch(path, options)
      } catch (error) {
        const failure = new Error(tr('errNetwork'))
        failure.cause = error
        throw failure
      }
      let data = null
      try {
        data = await response.json()
      } catch {
        /* a non-JSON body is reported through the status below */
      }
      if (!response.ok) {
        const failure = new Error(response.status === 401 ? tr('errAuth') : (data?.message || data?.error || `HTTP ${response.status}`))
        failure.status = response.status
        failure.code = data?.error
        failure.data = data
        throw failure
      }
      return data
    }

    function messageOf(error) {
      if (error?.status === 401) return tr('errAuth')
      if (error?.code === 'storage_unavailable') {
        return error?.data?.detail ? `${tr('errStorage')}：${error.data.detail}` : tr('errStorage')
      }
      if (error?.code === 'stale_revision') return tr('errStale')
      return error?.message || tr('errGeneric')
    }

    function sortCards(cards) {
      return cards.slice().sort((a, b) => {
        if (a.updatedAt === b.updatedAt) return a.id < b.id ? 1 : -1
        return a.updatedAt < b.updatedAt ? 1 : -1
      })
    }

    function upsert(card) {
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

    /** Client-side services captured lazily; absent in a bare profile. */
    const clientServices = { uiWorkspace: null, workspaces: null }

    // ---------------------------------------------------------------- actions
    /** First line is the title; the rest is the body — one box, one gesture. */
    function splitNote(text) {
      const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
      const title = (lines.shift() ?? '').trim().slice(0, 200)
      const body = lines.join('\n').replace(/^\n+/, '').slice(0, 4000)
      return { title, body }
    }

    let composerElement = null
    let boardElement = null
    function focusComposer() {
      try {
        composerElement?.focus()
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
          if (boardElement) boardElement.scrollTop = 0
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
        set({ drawerEditing: false, drawerDraft: '', drawerError: null })
      } catch (error) {
        if (error?.code === 'stale_revision' && error.data?.card) upsert(error.data.card)
        set({ drawerError: messageOf(error) })
      }
    }

    function setThread(thread) {
      set({ threads: [thread, ...state.threads.filter((item) => item.id !== thread.id)] })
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
        if (data?.card) upsert(data.card)
        if (data?.thread) setThread(data.thread)
        set({ discussDraft: '', discussMode: 'new', forkThreadId: null })
        openSession(data.sessionId)
      } catch (error) {
        if (error?.data?.thread) setThread(error.data.thread)
        if (error?.data?.card) upsert(error.data.card)
        set({ drawerError: messageOf(error) })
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
          set({ boardStatus: current.status, query: '' })
        }
        set({ noteErrors: { ...state.noteErrors, [card.id]: message } })
      }
    }

    // ---------------------------------------------------------------- helpers
    const KIND_COLORS = {
      idea: 'var(--dsw-alias-brand-primary)',
      reminder: 'var(--dsw-alias-state-warn-primary)',
      reference: 'var(--dsw-alias-state-idle-primary)',
    }

    function kindColor(kind) {
      return KIND_COLORS[kind] ?? 'var(--dsw-alias-border-l2)'
    }

    function kindLabel(kind) {
      const key = `kind.${kind}`
      const label = tr(key)
      return label === key ? kind : label
    }

    function relTime(iso) {
      const at = Date.parse(iso)
      if (!Number.isFinite(at)) return ''
      const delta = Date.now() - at
      if (delta < 60 * 1000) return tr('justNow')
      if (delta < 60 * 60 * 1000) return tr('minutesAgo').replace('{n}', String(Math.floor(delta / 60000)))
      if (delta < 24 * 60 * 60 * 1000) return tr('hoursAgo').replace('{n}', String(Math.floor(delta / 3600000)))
      if (delta < 7 * 24 * 60 * 60 * 1000) return tr('daysAgo').replace('{n}', String(Math.floor(delta / 86400000)))
      try {
        return new Date(at).toLocaleDateString()
      } catch {
        return ''
      }
    }

    // ---------------------------------------------------------------- styling
    const CSS = `
.cb-root {
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font: 13px/1.55 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.cb-head {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 16px 24px 10px;
  padding-top: calc(16px + var(--dsh-frame-top-clearance, 0px));
}
.cb-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 24px 24px;
}
.cb-title { margin: 0; font-size: 16px; font-weight: 600; }
.cb-count { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.cb-search {
  margin-left: auto;
  width: 200px;
  box-sizing: border-box;
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
}
.cb-search:focus-visible, .cb-btn:focus-visible, .cb-chip:focus-visible,
.cb-icon-btn:focus-visible, .cb-toast-action:focus-visible {
  outline: 2px solid var(--dsw-alias-border-selected);
  outline-offset: 1px;
}
/* Text surfaces show focus through the composer border; a ring on the
   textarea itself reads as a stray white line over a dark board. */
.cb-textarea:focus-visible, .cb-edit-textarea:focus-visible { outline: none; }
.cb-dock {
  position: relative;
  flex: none;
  padding: 10px 24px 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
}
.cb-toast-host { position: relative; flex: none; }
.cb-composer {
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  border-radius: var(--dsw-radius-panel, 12px);
  padding: 10px 12px;
  margin-bottom: 0;
}
.cb-composer:focus-within { border-color: var(--dsw-alias-border-selected); }
.cb-textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 44px;
  max-height: 140px;
  overflow-y: auto;
  resize: none;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  outline: none;
}
.cb-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.cb-hint { color: var(--dsw-alias-label-secondary); font-size: 11px; margin-right: 2px; }
.cb-chip {
  font: inherit;
  font-size: 12px;
  padding: 3px 9px;
  border-radius: 999px;
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l1);
}
.cb-chip[aria-pressed="true"] {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-selected);
  background: var(--dsw-alias-bg-layer-2);
}
.cb-btn {
  font: inherit;
  font-size: 12px;
  padding: 4px 12px;
  border-radius: 8px;
  cursor: pointer;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
}
.cb-btn-primary {
  color: var(--dsw-alias-bg-base);
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.cb-btn:disabled { cursor: not-allowed; opacity: 0.5; }
.cb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(228px, 1fr)); gap: 12px; align-items: start; }
.cb-note {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 104px;
  box-sizing: border-box;
  padding: 10px 12px 8px 13px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-left: 3px solid var(--cb-kind, var(--dsw-alias-brand-primary));
  border-radius: var(--dsw-radius-panel, 12px);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}
.cb-note:hover { border-color: var(--dsw-alias-border-l2); border-left-color: var(--cb-kind, var(--dsw-alias-brand-primary)); }
.cb-note-editing { cursor: default; }
.cb-note-title { margin: 0 0 4px; font-size: 13px; font-weight: 600; word-break: break-word; }
.cb-note-open { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.cb-note-open:focus-visible { outline: 2px solid var(--dsw-alias-border-selected); }
.cb-note-error { white-space: pre-line; overflow-wrap: anywhere; margin: 5px 0; color: var(--dsw-alias-state-error-primary); }
.cb-note-body {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 8;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.cb-note-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: auto;
  padding-top: 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.cb-kind { color: var(--cb-kind, var(--dsw-alias-label-secondary)); }
.cb-actions { display: flex; gap: 2px; margin-left: auto; opacity: 0; transition: opacity 0.12s ease; }
.cb-note:hover .cb-actions, .cb-note:focus-within .cb-actions, .cb-note:focus .cb-actions { opacity: 1; }
.cb-actions-visible { opacity: 1; }
@media (hover: none) { .cb-actions { opacity: 1; } }
.cb-icon-btn {
  font: inherit;
  font-size: 11px;
  padding: 2px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.cb-icon-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.cb-edit-textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 96px;
  resize: vertical;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  outline: none;
}
.cb-actions-edit { display: flex; gap: 6px; margin-left: auto; }
.cb-empty {
  margin-top: 8px;
  padding: 28px 16px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  border: 1px dashed var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-panel, 12px);
}
.cb-error {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
  padding: 8px 12px;
  border-radius: 8px;
  color: var(--dsw-alias-state-error-primary);
  border: 1px solid var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-1);
}
.cb-error .cb-btn { margin-left: auto; }
.cb-toast {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 10px);
  transform: translateX(-50%);
  z-index: 50;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: calc(100% - 32px);
  box-sizing: border-box;
  padding: 8px 14px;
  border-radius: 10px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.18);
}
.cb-toast-action {
  font: inherit;
  font-size: 12px;
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-brand-primary);
  cursor: pointer;
}
.cb-drawer-backdrop {
  position: absolute;
  inset: 0;
  z-index: 30;
  background: rgba(0, 0, 0, 0.18);
}
.cb-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 31;
  width: 420px;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  border-left: 1px solid var(--dsw-alias-border-l1);
  box-shadow: -10px 0 28px rgba(0, 0, 0, 0.18);
}
.cb-drawer-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.cb-drawer-titles { flex: 1; min-width: 0; }
.cb-drawer-title { margin: 0; font-size: 15px; font-weight: 600; word-break: break-word; }
.cb-drawer-meta { margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.cb-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 14px 16px 18px;
}
.cb-drawer-text { margin: 0; white-space: pre-wrap; word-break: break-word; }
.cb-drawer-actions { display: flex; gap: 8px; margin-top: 10px; }
.cb-section-title {
  margin: 0 0 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--dsw-alias-label-secondary);
}
.cb-project-path {
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cb-project-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.cb-thread { display: flex; align-items: center; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.cb-thread-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.cb-thread-open:hover .cb-thread-title { color: var(--dsw-alias-label-primary); }
.cb-thread-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-border-selected);
}
.cb-thread-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.cb-thread-time { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.cb-thread-archived { opacity: 0.6; }
.cb-link {
  align-self: flex-start;
  padding: 4px 0;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
}
.cb-drawer-foot {
  flex: none;
  padding: 10px 16px 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.cb-drawer-foot-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.cb-drawer-foot-row .cb-muted { flex: 1; min-width: 0; }
.cb-drawer-error {
  margin-top: auto;
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: 8px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
}
.cb-muted { color: var(--dsw-alias-label-secondary); }
.cb-small { font-size: 11px; }
.cb-thread-count { margin-left: 2px; color: var(--dsw-alias-label-secondary); }
.cb-fork-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  padding: 4px 8px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.cb-fork-chip-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cb-thread-renaming { padding: 4px 0; }
.cb-rename-input {
  flex: 1;
  min-width: 0;
  padding: 4px 8px;
  border: 1px solid var(--dsw-alias-border-selected);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
  font-size: 12px;
}

@media (max-width: 520px) {
  .cb-head { padding: 12px 14px 8px; padding-top: calc(12px + var(--dsh-frame-top-clearance, 0px)); }
  .cb-scroll { padding: 2px 14px 18px; }
  .cb-dock { padding: 8px 14px 12px; }
  .cb-search { width: 120px; }
  .cb-grid { grid-template-columns: 1fr; }
  .cb-count { display: none; }
  .cb-drawer { width: 100%; border-left: 0; }
  .cb-drawer-backdrop { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .cb-actions { transition: none; }
}
`

    function Styles() {
      return h('style', null, CSS)
    }

    // ---------------------------------------------------------------- views
    function Composer() {
      const s = useStore()
      const ready = splitNote(s.composer).title.length > 0

      function submit() {
        if (s.busy || !ready) return
        void createNote()
      }

      return h('div', { className: 'cb-composer' },
        h('textarea', {
          ref: (element) => {
            composerElement = element
          },
          className: 'cb-textarea',
          rows: 2,
          value: s.composer,
          placeholder: tr('placeholder'),
          'aria-label': tr('placeholder'),
          'aria-keyshortcuts': 'N',
          onChange: (event) => set({ composer: event.target.value }),
          onKeyDown: (event) => {
            // Enter confirms an IME candidate first; never submit mid-composition.
            if (event.nativeEvent?.isComposing) return
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          },
        }),
        h('div', { className: 'cb-chips' },
          h('span', { className: 'cb-hint' }, tr('kindHint')),
          (s.kinds.length > 0 ? s.kinds : KIND_ORDER).map((kind) => h('button', {
            key: kind,
            type: 'button',
            className: 'cb-chip',
            'aria-pressed': s.composerKind === kind,
            onClick: () => set({ composerKind: kind }),
          }, kindLabel(kind))),
          h('button', {
            type: 'button',
            className: 'cb-btn cb-btn-primary',
            disabled: s.busy || !ready,
            title: tr('stick'),
            onClick: submit,
          }, tr('stick')),
        ),
      )
    }

    function NoteStatusButton({ card, className }) {
      const s = useStore()
      const action = card.pendingAction || (card.status === 'active' ? 'archive' : 'restore')
      const hasThreads = s.threads.some((thread) => thread.cardId === card.id)
      const label = card.pendingAction
        ? tr(action === 'archive' ? 'retryArchive' : 'retryRestore')
        : tr(action === 'restore' ? 'restore' : (hasThreads ? 'tearWithSessions' : 'tear'))
      return h('button', {
        type: 'button',
        className,
        disabled: s.busy || s.discussBusy,
        onClick: () => void changeNoteStatus(card, action),
      }, label)
    }

    function NoteStatusError({ card }) {
      const s = useStore()
      const message = s.noteErrors[card.id] || (card.pendingAction ? tr('syncPending') : '')
      return message ? h('p', { className: 'cb-note-error', role: 'alert' }, message) : null
    }

    function NoteCard({ card }) {
      const s = useStore()
      const activeThreads = s.threads.filter((thread) => thread.cardId === card.id && !thread.archivedAt).length

      return h('article', {
        className: 'cb-note',
        style: { '--cb-kind': kindColor(card.kind) },
        'aria-label': card.title,
        onClick: (event) => {
          if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) return
          openCard(card.id)
        },
      },
      h('h2', { className: 'cb-note-title' },
        h('button', { type: 'button', className: 'cb-note-open', onClick: () => openCard(card.id) }, card.title)),
      card.body ? h('p', { className: 'cb-note-body' }, card.body) : null,
      h(NoteStatusError, { card }),
      h('div', { className: 'cb-note-foot' },
        h('span', { className: 'cb-kind' }, kindLabel(card.kind)),
        h('span', { 'aria-hidden': 'true' }, '·'),
        h('time', { dateTime: card.updatedAt }, relTime(card.updatedAt)),
        activeThreads > 0
          ? h('span', { className: 'cb-thread-count' }, tr('threadCount').replace('{n}', String(activeThreads)))
          : null,
        h('div', { className: card.pendingAction || card.status === 'archived' ? 'cb-actions cb-actions-visible' : 'cb-actions' },
          h(NoteStatusButton, { card, className: 'cb-icon-btn' }),
        ),
      ))
    }

    function DrawerEditor({ card }) {
      const s = useStore()
      const ref = React.useRef(null)

      React.useEffect(() => {
        const element = ref.current
        if (element) {
          element.focus()
          try {
            element.setSelectionRange(element.value.length, element.value.length)
          } catch {
            /* ignore */
          }
        }
      }, [])

      return h('div', null,
        h('textarea', {
          ref,
          className: 'cb-edit-textarea',
          rows: 8,
          value: s.drawerDraft,
          'aria-label': tr('edit'),
          onChange: (event) => set({ drawerDraft: event.target.value }),
          onKeyDown: (event) => {
            if (event.nativeEvent?.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              cancelDrawerEdit()
            } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void saveDrawerEdit(card)
            }
          },
        }),
        h('div', { className: 'cb-chips' },
          (s.kinds.length > 0 ? s.kinds : KIND_ORDER).map((kind) => h('button', {
            key: kind,
            type: 'button',
            className: 'cb-chip',
            'aria-pressed': s.drawerKind === kind,
            onClick: () => set({ drawerKind: kind }),
          }, kindLabel(kind))),
          h('div', { className: 'cb-actions-edit' },
            h('button', { type: 'button', className: 'cb-btn', onClick: cancelDrawerEdit }, tr('cancel')),
            h('button', {
              type: 'button',
              className: 'cb-btn cb-btn-primary',
              disabled: s.busy,
              onClick: () => void saveDrawerEdit(card),
            }, tr('save')),
          ),
        ),
      )
    }

    function ThreadRow({ thread, archived, readOnly }) {
      const s = useStore()

      if (readOnly) {
        return h('div', { className: 'cb-thread' },
          h('span', { className: 'cb-thread-title' }, thread.title),
          h('span', { className: 'cb-thread-time' }, relTime(thread.createdAt)))
      }

      if (s.renamingThreadId === thread.id) {
        return h('div', { className: 'cb-thread cb-thread-renaming' },
          h('input', {
            className: 'cb-rename-input',
            value: s.renameDraft,
            autoFocus: true,
            'aria-label': tr('renameThread'),
            onChange: (event) => set({ renameDraft: event.target.value }),
            onKeyDown: (event) => {
              if (event.nativeEvent?.isComposing) return
              if (event.key === 'Escape') {
                event.preventDefault()
                cancelRename()
              } else if (event.key === 'Enter') {
                event.preventDefault()
                void saveRename(thread)
              }
            },
          }),
          h('button', { type: 'button', className: 'cb-icon-btn', onClick: () => void saveRename(thread) }, tr('save')),
          h('button', { type: 'button', className: 'cb-icon-btn', onClick: cancelRename }, tr('cancel')),
        )
      }

      return h('div', { className: archived ? 'cb-thread cb-thread-archived' : 'cb-thread' },
        h('button', {
          type: 'button',
          className: 'cb-thread-open',
          title: tr('openDiscussion'),
          onClick: () => openSession(thread.sessionId),
        },
        h('span', { className: 'cb-thread-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'cb-thread-title' }, thread.title),
        h('span', { className: 'cb-thread-time' }, relTime(thread.createdAt))),
        archived
          ? h('button', { type: 'button', className: 'cb-icon-btn', onClick: () => void restoreThread(thread) }, tr('restore'))
          : h(React.Fragment, null,
            h('button', {
              type: 'button',
              className: 'cb-icon-btn',
              title: tr('forkThread'),
              'aria-label': tr('forkThread'),
              onClick: () => startFork(thread),
            }, tr('forkThread')),
            h('button', {
              type: 'button',
              className: 'cb-icon-btn',
              title: tr('renameThread'),
              'aria-label': tr('renameThread'),
              onClick: () => startRename(thread),
            }, tr('renameThread')),
            h('button', {
              type: 'button',
              className: 'cb-icon-btn',
              title: tr('archiveThread'),
              'aria-label': tr('archiveThread'),
              onClick: () => void archiveThread(thread),
            }, tr('archive'))),
      )
    }

    function Drawer() {
      const s = useStore()
      const card = findCard(s.openCardId)
      if (!card) return null
      const readOnly = card.status !== 'active' || Boolean(card.pendingAction)
      const threads = s.threads.filter((thread) => thread.cardId === card.id)
      const activeThreads = threads.filter((thread) => !thread.archivedAt)
      const archivedThreads = threads.filter((thread) => thread.archivedAt)

      return h(React.Fragment, null,
        h('div', { className: 'cb-drawer-backdrop', onClick: closeDrawer }),
        h('aside', { className: 'cb-drawer', role: 'dialog', 'aria-label': card.title },
          h('header', { className: 'cb-drawer-head' },
            h('div', { className: 'cb-drawer-titles' },
              h('h2', { className: 'cb-drawer-title' }, card.title),
              h('div', { className: 'cb-drawer-meta' }, kindLabel(card.kind), ' · ', relTime(card.updatedAt))),
            h('button', {
              type: 'button',
              className: 'cb-icon-btn',
              title: tr('close'),
              'aria-label': tr('close'),
              onClick: closeDrawer,
            }, '✕')),
          h('div', { className: 'cb-drawer-body' },
            s.drawerEditing && !readOnly
              ? h(DrawerEditor, { card })
              : h(React.Fragment, null,
                card.body
                  ? h('p', { className: 'cb-drawer-text' }, card.body)
                  : h('p', { className: 'cb-drawer-text cb-muted' }, tr('noBody')),
                h('div', { className: 'cb-drawer-actions' },
                  !readOnly && h('button', { type: 'button', className: 'cb-btn', onClick: () => beginDrawerEdit(card) }, tr('edit')),
                  h(NoteStatusButton, { card, className: 'cb-btn' }))),
            h(NoteStatusError, { card }),
            h('section', null,
              h('h3', { className: 'cb-section-title' }, tr('project')),
              card.projectPath
                ? h(React.Fragment, null,
                  h('div', { className: 'cb-project-path', title: card.projectPath }, card.projectPath),
                  !readOnly && h('div', { className: 'cb-project-actions' },
                    h('button', { type: 'button', className: 'cb-btn', onClick: () => void openProject(card) }, tr('openProject')),
                    h('span', { className: 'cb-muted cb-small' }, tr('projectHint'))))
                : h('p', { className: 'cb-muted cb-small' }, tr('projectNotYet'))),
            h('section', null,
              h('h3', { className: 'cb-section-title' }, tr('discussions')),
              threads.length === 0
                ? h('p', { className: 'cb-muted cb-small' }, tr(readOnly ? 'noStoredThreads' : 'noThreads'))
                : null,
              activeThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, readOnly })),
              archivedThreads.length > 0
                ? h('button', {
                  type: 'button',
                  className: 'cb-link',
                  onClick: () => set({ showArchivedThreads: !state.showArchivedThreads }),
                }, s.showArchivedThreads
                  ? tr('hideArchived')
                  : tr('showArchived').replace('{n}', String(archivedThreads.length)))
                : null,
              s.showArchivedThreads
                ? archivedThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, archived: true, readOnly }))
                : null),
            s.drawerError ? h('div', { className: 'cb-drawer-error', role: 'alert' }, s.drawerError) : null),
          !readOnly && h('footer', { className: 'cb-drawer-foot' },
            s.discussMode === 'fork' && s.forkThreadId !== null
              ? h('div', { className: 'cb-fork-chip' },
                h('span', { className: 'cb-fork-chip-text' }, tr('forkFrom').replace('{title}', (s.threads.find((thread) => thread.id === s.forkThreadId) ?? {}).title ?? '')),
                h('button', {
                  type: 'button',
                  className: 'cb-icon-btn',
                  title: tr('cancel'),
                  'aria-label': tr('cancel'),
                  onClick: cancelFork,
                }, '✕'))
              : null,
            h('textarea', {
              className: 'cb-textarea cb-drawer-input',
              rows: 2,
              value: s.discussDraft,
              placeholder: tr('discussPlaceholder'),
              'aria-label': tr('discussPlaceholder'),
              onChange: (event) => set({ discussDraft: event.target.value }),
              onKeyDown: (event) => {
                if (event.nativeEvent?.isComposing) return
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void submitDiscussion()
                }
              },
            }),
            h('div', { className: 'cb-drawer-foot-row' },
              h('span', { className: 'cb-muted cb-small' }, s.discussMode === 'fork'
                ? tr('forkHint')
                : (card.projectPath ? tr('discussHintExisting') : tr('discussHintUpgrade'))),
              h('button', {
                type: 'button',
                className: 'cb-btn cb-btn-primary',
                disabled: s.discussBusy || s.discussDraft.trim().length === 0,
                onClick: () => void submitDiscussion(),
              }, s.discussBusy ? tr('starting') : (s.discussMode === 'fork' ? tr('startFork') : tr('startDiscussion')))))),
      )
    }

    function Toast() {
      const s = useStore()
      const toast = s.toast
      if (!toast) return null
      return h('div', { className: 'cb-toast', role: 'status' },
        h('span', null, toast.message),
        toast.actionLabel
          ? h('button', {
            type: 'button',
            className: 'cb-toast-action',
            disabled: s.busy || s.discussBusy,
            onClick: () => {
              const action = toast.action
              set({ toast: null })
              void action?.()
            },
          }, toast.actionLabel)
          : null)
    }

    function WhiteboardPage() {
      const s = useStore()
      const searchRef = React.useRef(null)

      React.useEffect(() => {
        if (state.phase === 'idle') void load()
      }, [])

      React.useEffect(() => {
        function onKeyDown(event) {
          if (event.metaKey || event.ctrlKey || event.altKey) return
          const target = event.target
          const typing = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')
          if (event.key === 'Escape') {
            if (state.openCardId !== null) {
              event.preventDefault()
              closeDrawer()
            } else if (typing && typeof target.blur === 'function') {
              target.blur()
            }
            return
          }
          if (typing || state.openCardId !== null) return
          if ((event.key === 'n' || event.key === 'N') && state.boardStatus === 'active') {
            event.preventDefault()
            focusComposer()
          } else if (event.key === '/') {
            event.preventDefault()
            try {
              searchRef.current?.focus()
            } catch {
              /* best-effort */
            }
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [])

      const inArchive = s.boardStatus === 'archived'
      const listed = s.cards.filter((card) => card.status === s.boardStatus)
      const query = s.query.trim().toLowerCase()
      const visible = query.length === 0
        ? listed
        : listed.filter((card) => `${card.title}\n${card.body}\n${card.kind}\n${kindLabel(card.kind)}`.toLowerCase().includes(query))

      let body
      if (s.phase === 'error' && s.cards.length === 0) {
        body = h('div', { className: 'cb-empty' }, tr('loadFailed'))
      } else if (s.phase === 'loading' && s.cards.length === 0) {
        body = h('div', { className: 'cb-empty' }, tr('loading'))
      } else if (visible.length === 0) {
        body = h('div', { className: 'cb-empty' }, query.length > 0 ? tr('noMatch') : tr(inArchive ? 'archiveEmpty' : 'empty'))
      } else {
        body = h('div', { className: 'cb-grid' }, visible.map((card) => h(NoteCard, { key: card.id, card })))
      }

      return h('div', { className: 'cb-root' },
        h(Styles),
        h('header', { className: 'cb-head' },
          h('h1', { className: 'cb-title' }, tr(inArchive ? 'archiveBox' : 'title')),
          h('span', { className: 'cb-count' }, listed.length === 0
            ? tr('countZero')
            : tr('count').replace('{n}', String(listed.length))),
          h('button', {
            type: 'button',
            className: 'cb-btn',
            onClick: () => {
              closeDrawer()
              set({ boardStatus: inArchive ? 'active' : 'archived', query: '' })
              if (boardElement) boardElement.scrollTop = 0
            },
          }, tr(inArchive ? 'backToBoard' : 'archiveBox')),
          h('input', {
            ref: searchRef,
            className: 'cb-search',
            type: 'search',
            value: s.query,
            placeholder: tr('search'),
            'aria-label': tr('search'),
            'aria-keyshortcuts': '/',
            onChange: (event) => set({ query: event.target.value }),
          }),
        ),
        h('div', {
          className: 'cb-scroll',
          ref: (element) => {
            boardElement = element
          },
        },
        s.error
          ? h('div', { className: 'cb-error', role: 'alert' },
            h('span', null, s.error),
            h('button', {
              type: 'button',
              className: 'cb-btn',
              onClick: () => {
                set({ error: null })
                void load()
              },
            }, tr('retry')))
          : null,
        body),
        h('div', { className: inArchive ? 'cb-toast-host' : 'cb-dock' },
          h(Toast),
          !inArchive && h(Composer),
        ),
        s.openCardId !== null ? h(Drawer) : null,
      )
    }

    function SidebarIcon({ size = 16, active }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      },
      h('rect', { x: 1.6, y: 1.6, width: 12.8, height: 12.8, rx: 2, stroke: 'currentColor', strokeWidth: active ? 1.8 : 1.2 }),
      h('rect', { x: 3.6, y: 3.6, width: 4.4, height: 4.2, rx: 0.8, fill: 'currentColor', opacity: 0.85 }),
      h('rect', { x: 8.4, y: 3.6, width: 3.6, height: 3.2, rx: 0.8, fill: 'currentColor', opacity: 0.55 }),
      h('rect', { x: 4.4, y: 8.9, width: 4.2, height: 2.8, rx: 0.8, fill: 'currentColor', opacity: 0.4 }))
    }

    // ---------------------------------------------------------------- plugin
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        globalThis.__CARD_BENCH__ = { phase: 'apply', at: new Date().toISOString(), seats: {} }

        function noteSeat(seat, ok, detail) {
          globalThis.__CARD_BENCH__.seats[seat] = ok ? 'ok' : String(detail ?? 'failed')
          if (!ok) console.error(`[cardbench] seat failed: ${seat}`, detail)
        }

        try {
          ctx.effect(() => ctx.locale.register(NS, {
            zh: {
              panel: '白板',
              title: '想法白板',
              archiveBox: '归档箱',
              archiveEmpty: '归档箱里还没有便签。',
              backToBoard: '返回白板',
              tearWithSessions: '归档便签和会话',
              retryArchive: '重试归档',
              retryRestore: '重试恢复',
              syncPending: '会话同步尚未完成。',
              syncFailed: '部分会话未能同步，可重试。',
              sessionRunning: '会话还有工作在运行。等工作结束后重试。',
              noStoredThreads: '暂无讨论。',
              placeholder: '想到什么？贴一张…（Enter 贴上，Shift+Enter 换行）',
              search: '搜索便签',
              kindHint: '类型',
              'kind.idea': '想法',
              'kind.reminder': '提醒',
              'kind.reference': '参考',
              stick: '贴上',
              empty: '白板还空着。按 N，或者直接在下面的框里写一句。',
              noMatch: '没有匹配的便签',
              loading: '正在读取白板…',
              loadFailed: '白板数据没能加载。检查下面的错误，然后重试。',
              retry: '重试',
              edit: '编辑',
              tear: '撕掉',
              save: '保存',
              cancel: '取消',
              undo: '撤销',
              count: '{n} 张便签',
              countZero: '还没有便签',
              toastArchived: '便签已移入归档箱',
              toastRestored: '便签已贴回',
              errNetwork: '连不上宿主，请确认 DSH 还在运行',
              errAuth: '登录态已失效：请用启动时打印的新 URL 重新打开',
              errStorage: '白板存储不可用：数据文件可能损坏，已停止写入',
              errStale: '这张便签刚被别处改过，已换成最新版本，请再操作一次',
              errGeneric: '操作失败',
              justNow: '刚刚',
              minutesAgo: '{n} 分钟前',
              hoursAgo: '{n} 小时前',
              daysAgo: '{n} 天前',
              close: '关闭',
              noBody: '暂无正文',
              project: '项目',
              openProject: '打开项目',
              projectHint: '会话在 DSH 工作区里管理',
              projectNotYet: '还不是项目。第一次讨论会把这张便签升级成一个独立项目（建文件夹 + 工作区），会话由 DSH 管理。',
              discussions: '讨论',
              noThreads: '还没有讨论。说说你想围绕这张便签聊什么。',
              showArchived: '显示已归档（{n}）',
              hideArchived: '收起已归档',
              archiveThread: '归档',
              archive: '归档',
              restore: '恢复',
              openDiscussion: '打开讨论',
              discussPlaceholder: '新讨论：先说一句…（Enter 开始，Shift+Enter 换行）',
              discussHintUpgrade: '第一次讨论会创建项目文件夹与工作区',
              discussHintExisting: '会在 DSH 里打开新会话',
              startDiscussion: '开始讨论',
              starting: '正在打开…',
              toastThreadArchived: '已归档一条讨论',
              threadCount: '讨论 {n}',
              errNoSessionService: '打不开会话：客户端服务不可用',
              discussionStarted: '讨论已创建',
              open: '打开',
              renameThread: '重命名',
              forkThread: '分叉',
              forkFrom: '从「{title}」分叉',
              startFork: '分叉并开始',
              forkHint: '继承这条讨论到当前为止的上下文',
            },
            en: {
              panel: 'Whiteboard',
              title: 'Idea whiteboard',
              archiveBox: 'Archive',
              archiveEmpty: 'No archived notes yet.',
              backToBoard: 'Back to board',
              tearWithSessions: 'Archive note and sessions',
              retryArchive: 'Retry archive',
              retryRestore: 'Retry restore',
              syncPending: 'Session sync is incomplete.',
              syncFailed: 'Some sessions could not be synced. You can retry.',
              sessionRunning: 'This session still has work running. Retry when it finishes.',
              noStoredThreads: 'No discussions yet.',
              placeholder: 'Stick a note… (Enter to stick, Shift+Enter for a new line)',
              search: 'Search notes',
              kindHint: 'Kind',
              'kind.idea': 'Idea',
              'kind.reminder': 'Reminder',
              'kind.reference': 'Reference',
              stick: 'Stick',
              empty: 'The board is empty. Press N, or write in the box below.',
              noMatch: 'No notes match',
              loading: 'Loading the board…',
              loadFailed: 'The board could not be loaded. Check the error below, then retry.',
              retry: 'Retry',
              edit: 'Edit',
              tear: 'Tear off',
              save: 'Save',
              cancel: 'Cancel',
              undo: 'Undo',
              count: '{n} notes',
              countZero: 'No notes yet',
              toastArchived: 'Note moved to the archive',
              toastRestored: 'Note stuck back',
              errNetwork: 'Cannot reach the host; is DSH still running?',
              errAuth: 'Session expired: reopen the URL printed by the launcher',
              errStorage: 'Board storage is unavailable; writes are stopped until the data file is repaired',
              errStale: 'This note changed elsewhere; the latest version is shown, try again',
              errGeneric: 'Action failed',
              justNow: 'just now',
              minutesAgo: '{n} min ago',
              hoursAgo: '{n} h ago',
              daysAgo: '{n} d ago',
              close: 'Close',
              noBody: 'No body',
              project: 'Project',
              openProject: 'Open project',
              projectHint: 'Sessions are managed in the DSH workspace',
              projectNotYet: 'Not a project yet. The first discussion turns this note into its own project (folder + workspace); DSH manages the sessions.',
              discussions: 'Discussions',
              noThreads: 'No discussions yet. Say what you want to explore around this note.',
              showArchived: 'Show archived ({n})',
              hideArchived: 'Hide archived',
              archiveThread: 'Archive',
              archive: 'Archive',
              restore: 'Restore',
              openDiscussion: 'Open discussion',
              discussPlaceholder: 'New discussion: say something… (Enter to start, Shift+Enter for a new line)',
              discussHintUpgrade: 'The first discussion creates the project folder and workspace',
              discussHintExisting: 'Opens a new session in DSH',
              startDiscussion: 'Start discussion',
              starting: 'Opening…',
              toastThreadArchived: 'Discussion archived',
              threadCount: '{n} discussions',
              errNoSessionService: 'Cannot open the session: client service unavailable',
              discussionStarted: 'Discussion created',
              open: 'Open',
              renameThread: 'Rename',
              forkThread: 'Fork',
              forkFrom: 'Fork of "{title}"',
              startFork: 'Fork and start',
              forkHint: 'Inherits this discussion up to now',
            },
          }), 'cardbench: dictionaries')
          noteSeat('locale', true)
        } catch (error) {
          noteSeat('locale', false, error)
        }

        try {
          translate = ctx.locale.bind(NS)
        } catch (error) {
          noteSeat('locale.bind', false, error)
        }

        // Optional navigation services used by the discussion drawer.
        try {
          ctx.inject(['uiWorkspace', 'workspaces'], (scope) => {
            scope.effect(() => {
              clientServices.uiWorkspace = scope.uiWorkspace
              clientServices.workspaces = scope.workspaces
              noteSeat('clientServices', true)
              return () => {
                clientServices.uiWorkspace = null
                clientServices.workspaces = null
              }
            }, 'cardbench: client services')
          })
        } catch (error) {
          noteSeat('clientServices', false, `inject: ${String(error?.message ?? error)}`)
        }

        // Full page: keyed `main` slot. `key` must equal the panellist `id`.
        try {
          ctx.slots.inject('main', () => {
            try {
              const dispose = ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, WhiteboardPage)
              noteSeat('main', true)
              return dispose
            } catch (error) {
              noteSeat('main', false, error)
            }
          })
        } catch (error) {
          noteSeat('main', false, `inject: ${String(error?.message ?? error)}`)
        }

        // Left rail: list slot whose `id` addresses the `main` key; icon only.
        try {
          ctx.slots.inject('sidebar.panellist', () => {
            try {
              const dispose = ctx.slots.register({
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 30,
                label: () => tr('panel'),
                locale: NS,
              }, SidebarIcon)
              noteSeat('sidebar.panellist', true)
              return dispose
            } catch (error) {
              noteSeat('sidebar.panellist', false, error)
            }
          })
        } catch (error) {
          noteSeat('sidebar.panellist', false, `inject: ${String(error?.message ?? error)}`)
        }
      },
    }
  },
})
