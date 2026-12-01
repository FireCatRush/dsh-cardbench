import { createInsertData } from './insert-data.js'
import { createDiscussionRecovery } from './discussion-recovery.js'

export function createDetailView({ React, controller, tr, format, CardBody, notes }) {
  const h = React.createElement
  const {
    getSnapshot, set, useStore, closeDrawer, beginDrawerEdit,
    cancelDrawerEdit, saveDrawerEdit, archiveThread, restoreThread, startFork,
    cancelFork, startRename, cancelRename, saveRename, openSession,
    openProject, submitDiscussion, KIND_ORDER, getThreadsFor,
  } = controller
  const { kindLabel, kindColor, relTime } = format
  const { NoteStatusButton, NoteStatusError } = notes
  const InsertData = createInsertData({ React, tr, controller })
  const Recovery = createDiscussionRecovery({ React, controller, tr })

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
    const sessionArchived = s.archivedSessionIds?.has(thread.sessionId)
    const [restoring, setRestoring] = React.useState(false)
    const [restoreError, setRestoreError] = React.useState('')

    async function restoreSession() {
      setRestoring(true)
      setRestoreError('')
      try { await controller.restoreNativeSession(thread) }
      catch (error) { setRestoreError(error?.message || tr('errGeneric')) }
      finally { setRestoring(false) }
    }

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
        h('button', { type: 'button', className: 'cb-icon-btn', disabled: s.busy, onClick: () => void saveRename(thread) }, tr('save')),
        h('button', { type: 'button', className: 'cb-icon-btn', onClick: cancelRename }, tr('cancel')),
      )
    }

    const row = h('div', { className: archived ? 'cb-thread cb-thread-archived' : 'cb-thread' },
      h('button', {
        type: 'button',
        className: 'cb-thread-open',
        title: tr(sessionArchived ? 'nativeSessionArchived' : 'openDiscussion'),
        disabled: sessionArchived,
        onClick: () => openSession(thread.sessionId),
      },
      h('span', { className: 'cb-thread-dot', 'aria-hidden': 'true' }),
      h('span', { className: 'cb-thread-caption' },
        h('span', { className: 'cb-thread-title' }, thread.title),
        sessionArchived && !archived && h('span', { className: 'cb-thread-time' }, tr('nativeSessionArchived'))),
      !sessionArchived && h('span', { className: 'cb-thread-time' }, relTime(thread.createdAt))),
      archived
        ? h('button', { type: 'button', className: 'cb-icon-btn', onClick: () => void restoreThread(thread) }, tr('restore'))
        : h(React.Fragment, null,
          sessionArchived || restoring ? h('button', {
            type: 'button', className: 'cb-icon-btn', disabled: restoring, 'aria-busy': restoring || undefined,
            onClick: restoreSession,
          }, tr(restoring ? 'restoringNativeSession' : 'restoreNativeSession')) : h('button', {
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
            disabled: restoring, onClick: () => startRename(thread),
          }, tr('renameThread')),
          h('button', {
            type: 'button',
            className: 'cb-icon-btn',
            title: tr('archiveThread'),
            'aria-label': tr('archiveThread'),
            disabled: restoring, onClick: () => void archiveThread(thread),
          }, tr('archive'))),
    )
    return h(React.Fragment, null, row,
      sessionArchived && restoreError && h('p', { className: 'cb-drawer-error', role: 'alert' }, restoreError))
  }

  function Drawer({ card, inline = false }) {
    const s = useStore()
    const sheet = React.useRef(null)
    const closeButton = React.useRef(null)
    const cardId = card?.id
    React.useEffect(() => {
      const panel = sheet.current
      if (inline || !panel) return
      const doc = panel.ownerDocument
      const board = controller.elements.board
      const opener = board?.querySelector('[data-cb-card="' + CSS.escape(cardId) + '"] .cb-note-open')
      closeButton.current.focus({ preventScroll: true })
      return () => {
        const next = getSnapshot()
        if (next.section !== 'board' || next.view !== 'grid' || next.openCardId !== null || !board?.isConnected) return
        if (doc.activeElement !== doc.body && !panel.contains(doc.activeElement)) return
        const nextFocus = opener?.isConnected ? opener :
          board.querySelector('.cb-note-open') || board.closest('.cb-root')?.querySelector('.cb-search')
        nextFocus?.focus({ preventScroll: true })
      }
    }, [cardId, inline])

    function handleSheetKey(event) {
      if (event.key !== 'Tab' || event.defaultPrevented) return
      const controls = [...event.currentTarget.querySelectorAll('button, input, textarea, select, a[href], [tabindex], summary, [contenteditable="true"]')]
        .filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length)
      const first = controls[0]
      const last = controls.at(-1)
      if (event.shiftKey && event.target === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && event.target === last) {
        event.preventDefault()
        first.focus()
      }
    }
    if (!card) return null
    const readOnly = card.status !== 'active' || Boolean(card.pendingAction)
    const threads = getThreadsFor(card.id)
    const activeThreads = threads.filter((thread) => !thread.archivedAt)
    const archivedThreads = threads.filter((thread) => thread.archivedAt)
    const forkSource = s.discussMode === 'fork' ? threads.find(thread => thread.id === s.forkThreadId) : null
    const forkSourceArchived = forkSource && (forkSource.archivedAt || s.archivedSessionIds?.has(forkSource.sessionId))

    return h(React.Fragment, null,
      !inline && h('div', { className: 'cb-drawer-backdrop', onClick: closeDrawer }),
      h(inline ? 'section' : 'aside', {
        ref: sheet,
        onKeyDown: inline ? undefined : handleSheetKey,
        className: inline ? 'cb-detail' : 'cb-drawer',
        id: inline ? 'cb-main-detail' : undefined,
        role: inline ? 'region' : 'dialog',
        'aria-label': card.title,
        style: { '--cb-kind': kindColor(card.kind) },
      },
        h('header', { className: 'cb-drawer-head' },
          h('div', { className: 'cb-drawer-titles' },
            h('div', { className: 'cb-drawer-meta' },
              h('span', { className: 'cb-kind' }, kindLabel(card.kind)),
              h('time', { dateTime: card.updatedAt }, relTime(card.updatedAt))),
            h('h2', { className: 'cb-drawer-title' }, card.title)),
          !inline && h('button', {
            ref: closeButton,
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
              card.body || card.blocks?.length
                ? h(CardBody, { body: card.body, blocks: card.blocks })
                : h('p', { className: 'cb-drawer-text cb-muted' }, tr('noBody')),
              h('div', { className: 'cb-drawer-actions' },
                h('button', { type: 'button', className: 'cb-btn', onClick: () => controller.openIdeaTree(card.id) }, tr('treeOpen')),
                !readOnly && h('button', { type: 'button', className: 'cb-btn', onClick: () => beginDrawerEdit(card) }, tr('edit')),
                h(NoteStatusButton, { card, className: 'cb-btn', busy: s.busy || s.discussBusy, hasThreads: threads.length > 0 })),
              !readOnly && h(InsertData, { key: card.id, card })),
          h(NoteStatusError, { card, error: s.noteErrors[card.id] }),
          card.pendingDiscussion && h(Recovery, { key: card.pendingDiscussion.operationId, card }),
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
                onClick: () => set({ showArchivedThreads: !getSnapshot().showArchivedThreads }),
              }, s.showArchivedThreads
                ? tr('hideArchived')
                : tr('showArchived').replace('{n}', String(archivedThreads.length)))
              : null,
            s.showArchivedThreads
              ? archivedThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, archived: true, readOnly }))
              : null),
          s.drawerError ? h('div', { className: 'cb-drawer-error', role: 'alert' }, s.drawerError) : null),
        !readOnly && !card.pendingDiscussion && h('footer', { className: 'cb-drawer-foot' },
          s.discussMode === 'fork' && s.forkThreadId !== null
            ? h('div', { className: 'cb-fork-chip' },
              h('span', { className: 'cb-fork-chip-text' }, tr('forkFrom').replace('{title}', () => forkSource?.title ?? '')),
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
                if (!forkSourceArchived) void submitDiscussion()
              }
            },
          }),
          h('div', { className: 'cb-drawer-foot-row' },
            h('span', { className: 'cb-muted cb-small' }, forkSourceArchived ? tr('forkSourceArchived') : s.discussMode === 'fork'
              ? tr('forkHint')
              : (card.projectPath ? tr('discussHintExisting') : tr('discussHintUpgrade'))),
            h('button', {
              type: 'button',
              className: 'cb-btn cb-btn-primary',
              disabled: s.discussBusy || Boolean(forkSourceArchived) || s.discussDraft.trim().length === 0,
              onClick: () => void submitDiscussion(),
            }, s.discussBusy ? tr('starting') : (s.discussMode === 'fork' ? tr('startFork') : tr('startDiscussion')))))),
    )
  }
  return Drawer
}
