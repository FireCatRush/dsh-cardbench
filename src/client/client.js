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
    const API = { cards: '/api/cardbench/cards', dispatch: '/api/cardbench/dispatch' }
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
      kinds: KIND_ORDER.slice(),
      query: '',
      composer: '',
      composerKind: 'idea',
      editingId: null,
      editText: '',
      editKind: 'idea',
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

    function beginEdit(card) {
      set({
        editingId: card.id,
        editText: card.body ? `${card.title}\n${card.body}` : card.title,
        editKind: card.kind,
      })
    }

    function cancelEdit() {
      set({ editingId: null, editText: '', editKind: 'idea' })
    }

    async function saveEdit(card) {
      const { title, body } = splitNote(state.editText)
      if (title.length === 0) return
      try {
        const data = await send('update', { id: card.id, title, body, kind: state.editKind }, card.rev)
        upsert(data.card)
        set({ editingId: null, editText: '', error: null })
      } catch (error) {
        if (error?.code === 'stale_revision' && error.data?.card) upsert(error.data.card)
        set({ editingId: null, editText: '', error: messageOf(error) })
      }
    }

    async function archiveNote(card) {
      try {
        const data = await send('archive', { id: card.id }, card.rev)
        upsert(data.card)
        showToast(tr('toastArchived'), tr('undo'), () => restoreNote(data.card))
      } catch (error) {
        if (error?.code === 'stale_revision' && error.data?.card) upsert(error.data.card)
        set({ error: messageOf(error) })
      }
    }

    async function restoreNote(card) {
      try {
        const data = await send('restore', { id: card.id }, card.rev)
        upsert(data.card)
        showToast(tr('toastRestored'), null, null)
      } catch (error) {
        if (error?.code === 'stale_revision' && error.data?.card) upsert(error.data.card)
        set({ error: messageOf(error) })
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
.cb-danger:hover { color: var(--dsw-alias-state-error-primary); }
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
@media (max-width: 520px) {
  .cb-head { padding: 12px 14px 8px; padding-top: calc(12px + var(--dsh-frame-top-clearance, 0px)); }
  .cb-scroll { padding: 2px 14px 18px; }
  .cb-dock { padding: 8px 14px 12px; }
  .cb-search { width: 120px; }
  .cb-grid { grid-template-columns: 1fr; }
  .cb-count { display: none; }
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

    function EditCard({ card }) {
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

      return h('article', { className: 'cb-note cb-note-editing', style: { '--cb-kind': kindColor(s.editKind) } },
        h('textarea', {
          ref,
          className: 'cb-edit-textarea',
          rows: 6,
          value: s.editText,
          'aria-label': tr('edit'),
          onChange: (event) => set({ editText: event.target.value }),
          onKeyDown: (event) => {
            if (event.nativeEvent?.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              cancelEdit()
            } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void saveEdit(card)
            }
          },
        }),
        h('div', { className: 'cb-chips' },
          (s.kinds.length > 0 ? s.kinds : KIND_ORDER).map((kind) => h('button', {
            key: kind,
            type: 'button',
            className: 'cb-chip',
            'aria-pressed': s.editKind === kind,
            onClick: () => set({ editKind: kind }),
          }, kindLabel(kind))),
          h('div', { className: 'cb-actions-edit' },
            h('button', { type: 'button', className: 'cb-btn', onClick: cancelEdit }, tr('cancel')),
            h('button', {
              type: 'button',
              className: 'cb-btn cb-btn-primary',
              disabled: s.busy,
              onClick: () => void saveEdit(card),
            }, tr('save')),
          ),
        ),
      )
    }

    function NoteCard({ card }) {
      const s = useStore()
      if (s.editingId === card.id) return h(EditCard, { card })

      function openEditor() {
        beginEdit(card)
      }

      return h('article', {
        className: 'cb-note',
        style: { '--cb-kind': kindColor(card.kind) },
        'aria-label': card.title,
        onClick: (event) => {
          if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) return
          openEditor()
        },
      },
      h('h2', { className: 'cb-note-title' }, card.title),
      card.body ? h('p', { className: 'cb-note-body' }, card.body) : null,
      h('div', { className: 'cb-note-foot' },
        h('span', { className: 'cb-kind' }, kindLabel(card.kind)),
        h('span', { 'aria-hidden': 'true' }, '·'),
        h('time', { dateTime: card.updatedAt }, relTime(card.updatedAt)),
        h('div', { className: 'cb-actions' },
          h('button', {
            type: 'button',
            className: 'cb-icon-btn',
            title: tr('edit'),
            'aria-label': tr('edit'),
            onClick: () => openEditor(),
          }, tr('edit')),
          h('button', {
            type: 'button',
            className: 'cb-icon-btn cb-danger',
            title: tr('tear'),
            'aria-label': tr('tear'),
            onClick: () => void archiveNote(card),
          }, tr('tear')),
        ),
      ))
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
            if (state.editingId !== null) {
              event.preventDefault()
              cancelEdit()
            } else if (typing && typeof target.blur === 'function') {
              target.blur()
            }
            return
          }
          if (typing) return
          if (event.key === 'n' || event.key === 'N') {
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

      const active = s.cards.filter((card) => card.status === 'active')
      const query = s.query.trim().toLowerCase()
      const visible = query.length === 0
        ? active
        : active.filter((card) => `${card.title}\n${card.body}\n${card.kind}`.toLowerCase().includes(query))

      let body
      if (s.phase === 'error' && s.cards.length === 0) {
        body = h('div', { className: 'cb-empty' }, tr('loadFailed'))
      } else if (s.phase === 'loading' && s.cards.length === 0) {
        body = h('div', { className: 'cb-empty' }, tr('loading'))
      } else if (visible.length === 0) {
        body = h('div', { className: 'cb-empty' }, query.length > 0 ? tr('noMatch') : tr('empty'))
      } else {
        body = h('div', { className: 'cb-grid' }, visible.map((card) => h(NoteCard, { key: card.id, card })))
      }

      return h('div', { className: 'cb-root' },
        h(Styles),
        h('header', { className: 'cb-head' },
          h('h1', { className: 'cb-title' }, tr('title')),
          h('span', { className: 'cb-count' }, active.length === 0
            ? tr('countZero')
            : tr('count').replace('{n}', String(active.length))),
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
        h('div', { className: 'cb-dock' },
          h(Toast),
          h(Composer),
        ),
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
              toastArchived: '已撕掉一张便签',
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
            },
            en: {
              panel: 'Whiteboard',
              title: 'Idea whiteboard',
              placeholder: 'Stick a note… (Enter to stick, Shift+Enter for a new line)',
              search: 'Search notes',
              kindHint: 'Kind',
              'kind.idea': 'Idea',
              'kind.reminder': 'Reminder',
              'kind.reference': 'Reference',
              stick: 'Stick',
              empty: 'The board is empty. Press N, or write in the box above.',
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
              toastArchived: 'Note torn off',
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
