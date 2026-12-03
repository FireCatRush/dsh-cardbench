import { createDiscussionRecovery } from './discussion-recovery.js'
import { createThreadRecovery } from './thread-recovery.js'
import { createBoardIcon } from './board-icon.js'
import { cardGroupId } from '../../shared/groups.js'
import { pendingThreadAction } from '../../shared/thread-status.js'
import { forkBlockReason } from '../format.js'
import { MAX_BODY, MAX_TITLE } from '../../shared/protocol.js'

export function createDetailView({ React, controller, tr, format, CardBody, notes, IdeaTree }) {
  const h = React.createElement
  const {
    getSnapshot, set, useStore, closeDrawer, beginDrawerEdit,
    changeDrawerEdit, cancelDrawerEdit, saveDrawerEdit, archiveThread, restoreThread, startFork,
    cancelFork, startRename, cancelRename, saveRename, openSession,
    openProject, submitDiscussion, getNodesFor,
  } = controller
  const { groupLabel, kindColor, relTime } = format
  const { RestoreNoteButton, NoteStatusError, CardOperationStatus, GroupPicker } = notes
  const Icon = createBoardIcon(React)
  const Recovery = createDiscussionRecovery({ React, controller, tr })
  const ThreadRecovery = createThreadRecovery({ React, tr })

  function CardActions({ card, busy, hasSessions, showStatusAction }) {
    const [expanded, setExpanded] = React.useState(false)
    const container = React.useRef(null)
    const trigger = React.useRef(null)
    const dialog = React.useRef(null)
    const archive = card.pendingAction ? card.pendingAction === 'archive' : card.status === 'active'
    const archiveDisabled = busy || !controller.mayWriteCard(card.id, 'archive')
    const title = tr('archiveNoteQuestion').replace('{title}', () => card.title)
    const descriptionId = 'cb-archive-description-' + card.id
    React.useEffect(() => {
      if (!expanded) return
      const element = container.current
      const doc = element.ownerDocument
      const outside = event => { if (!element.contains(event.target)) setExpanded(false) }
      doc.addEventListener('pointerdown', outside, true)
      return () => doc.removeEventListener('pointerdown', outside, true)
    }, [expanded])

    function dismiss() {
      setExpanded(false)
      trigger.current.focus({ preventScroll: true })
    }
    function confirmArchive() {
      if (archiveDisabled || !dialog.current.open) return
      dialog.current.close()
      void controller.changeNoteStatus(card, 'archive')
    }
    const menuId = 'cb-card-actions-' + card.id
    return h(React.Fragment, null,
      h('div', {
        ref: container, className: 'cb-card-actions',
        onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false) },
        onKeyDown: event => {
          if (expanded && event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            dismiss()
          }
        },
      },
      h('button', { ref: trigger, type: 'button', className: 'cb-btn cb-more-trigger',
        'aria-expanded': expanded, 'aria-controls': expanded ? menuId : undefined, onClick: () => setExpanded(!expanded) },
      tr('more'), h(Icon, { name: 'chevronDown', size: 14 })),
      expanded && h('div', { id: menuId, className: 'cb-card-action-list' },
        showStatusAction && (archive
          ? h('button', { type: 'button', className: 'cb-btn cb-archive-trigger', disabled: archiveDisabled,
            title: card.pendingDiscussion ? tr('pendingDiscussion') : undefined,
            'aria-haspopup': 'dialog', onClick: () => { dismiss(); dialog.current.showModal() } },
          tr(card.pendingAction === 'archive' ? 'retryArchive' : 'archive'))
          : h(RestoreNoteButton, { card, busy, className: 'cb-btn', onRestore: dismiss })),
        h('button', { type: 'button', className: 'cb-btn cb-delete-trigger', disabled: !controller.mayWriteCard(card.id, 'deleteNode'),
          'aria-haspopup': 'dialog', onClick: () => {
            dismiss()
            set({ deleteTarget: { cardId: card.id, nodeId: card.id, title: card.title } })
          } }, tr('permanentDelete')))),
      showStatusAction && archive && h('dialog', {
        ref: dialog, className: 'cb-archive-dialog', role: 'alertdialog',
        'aria-label': title, 'aria-describedby': descriptionId,
        // The native modal owns Escape and Tab while the board remains open underneath.
        onKeyDown: event => event.stopPropagation(),
      },
      h('h3', null, title),
      h('p', { id: descriptionId }, tr(hasSessions ? 'archiveNoteSessionsHint' : 'archiveNoteHint')),
      h('div', { className: 'cb-confirm-actions' },
        h('button', { type: 'button', className: 'cb-btn', onClick: () => dialog.current.close() }, tr('cancel')),
        h('button', { type: 'button', className: 'cb-btn cb-btn-primary', disabled: archiveDisabled, onClick: confirmArchive }, tr('confirmArchiveNote')))))
  }

  function DetailTitle({ card, edit, readOnly, busy }) {
    const trigger = React.useRef(null)
    const editor = React.useRef(null)
    const editing = edit?.field === 'title' && !readOnly
    const returnFocus = React.useRef(false)
    React.useEffect(() => {
      if (!editing) {
        const button = trigger.current
        if (returnFocus.current && button && button.ownerDocument.activeElement === button.ownerDocument.body) {
          button.focus({ preventScroll: true })
        }
        returnFocus.current = false
        return
      }

      returnFocus.current = true
      const area = editor.current
      const doc = area.ownerDocument
      let pressedInside = false
      function rememberPress(event) {
        pressedInside = event.composedPath().includes(area)
      }
      function cancelOutside(event) {
        // Wait for a click so scrolling or dragging a title selection keeps the draft.
        if (event.composedPath().includes(area) || (event.detail > 0 && pressedInside)) return
        if (controller.isCardBusy(card.id)) return
        returnFocus.current = false
        cancelDrawerEdit()
      }
      doc.addEventListener('pointerdown', rememberPress, true)
      doc.addEventListener('click', cancelOutside, true)
      return () => {
        doc.removeEventListener('pointerdown', rememberPress, true)
        doc.removeEventListener('click', cancelOutside, true)
      }
    }, [editing])

    if (!editing) {
      return h('h2', { className: 'cb-drawer-title', 'aria-label': card.title },
        readOnly || edit ? card.title : h('button', {
          ref: trigger, type: 'button', className: 'cb-title-trigger', disabled: busy,
          title: tr('editTitle'), 'aria-label': card.title + ' · ' + tr('editTitle'),
          onClick: () => beginDrawerEdit(card, 'title'),
        }, h('span', null, card.title), h(Icon, { name: 'pencil', size: 16 })))
    }
    return h('div', {
      ref: editor,
      className: 'cb-title-editor',
      onKeyDown: event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
          event.preventDefault()
          if (!busy) cancelDrawerEdit()
        } else if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
          event.preventDefault()
          void saveDrawerEdit()
        }
      },
    },
    h('input', {
      type: 'text', 'aria-label': tr('cardTitle'), value: edit.value, autoFocus: true, maxLength: MAX_TITLE,
      onFocus: event => event.target.select(), onChange: event => changeDrawerEdit({ value: event.target.value }),
    }),
    h('button', { type: 'button', className: 'cb-btn cb-btn-primary', disabled: busy || !edit.value.trim(), onClick: saveDrawerEdit }, tr('save')),
    h('button', { type: 'button', className: 'cb-btn', disabled: busy, onClick: cancelDrawerEdit }, tr('cancel')))
  }

  function DrawerEditor() {
    const s = useStore()
    const busy = !controller.mayWriteCard(s.drawerEdit.card.id, 'update')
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
        'aria-label': tr('description'),
        className: 'cb-edit-textarea',
        rows: 8,
        value: s.drawerEdit.value,
        maxLength: MAX_BODY,
        onChange: (event) => changeDrawerEdit({ value: event.target.value }),
        onKeyDown: (event) => {
          if (event.nativeEvent?.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            if (!busy) cancelDrawerEdit()
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void saveDrawerEdit()
          }
        },
      }),
      h('div', { className: 'cb-chips' },
        h(GroupPicker, { mode:'edit', value:s.drawerEdit.kind, onChange:kind => changeDrawerEdit({ kind }) }),
        h('div', { className: 'cb-actions-edit' },
          h('button', { type: 'button', className: 'cb-btn', disabled: busy, onClick: cancelDrawerEdit }, tr('cancel')),
          h('button', {
            type: 'button',
            className: 'cb-btn cb-btn-primary',
            disabled: busy,
            onClick: saveDrawerEdit,
          }, tr('save')),
        ),
      ),
    )
  }

  function Description({ card, editing, editable, busy }) {
    const pencil = React.useRef(null)
    const wasEditing = React.useRef(false)
    React.useLayoutEffect(() => {
      const button = pencil.current
      if (wasEditing.current && !editing && button?.disabled) return
      if (wasEditing.current && !editing && button && button.ownerDocument.activeElement === button.ownerDocument.body) {
        button.focus({ preventScroll: true })
      }
      wasEditing.current = editing
    }, [editing, busy])
    const heading = 'cb-description-' + card.id
    return h('section', { className: 'cb-description', 'aria-labelledby': heading },
      h('div', { className: 'cb-description-head' },
        h('h3', { id: heading, className: 'cb-section-title' }, tr('description')),
        editable && !editing && h('button', {
          ref: pencil, type: 'button', className: 'cb-icon-btn cb-description-edit', disabled: busy,
          'aria-label': tr('editDescription'), title: tr('editDescription'), onClick: () => beginDrawerEdit(card, 'body'),
        }, h(Icon, { name: 'pencil', size: 16 }))),
      editing ? h(DrawerEditor)
        : card.body || card.blocks?.length ? h(CardBody, { body: card.body, blocks: card.blocks })
          : h('p', { className: 'cb-description-empty' }, tr('emptyDescription')))
  }

  function ThreadRow({ thread, archived, readOnly, allowOpen }) {
    const s = useStore()
    const busy = !controller.mayWriteCard(thread.cardId, 'renameThread')
    const nodeBusy = verb => !controller.mayWriteCard(thread.cardId, verb, undefined, thread.id)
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
        allowOpen && !archived && !sessionArchived && thread.sessionId ? h('button', { type: 'button', className: 'cb-link',
          onClick: () => openSession(thread.sessionId) }, thread.title) : h('span', { className: 'cb-thread-title' }, thread.title),
        h('span', { className: 'cb-thread-time' }, relTime(thread.createdAt)))
    }

    const pending = pendingThreadAction(thread)
    if (pending) {
      return h(ThreadRecovery, { action: pending, title: thread.title, busy: nodeBusy('archiveThread'),
        onArchive: () => void archiveThread(thread), onRestore: () => void restoreThread(thread) })
    }

    if (s.renamingThread?.id === thread.id) {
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
              void saveRename()
            }
          },
        }),
        h('button', { type: 'button', className: 'cb-icon-btn', disabled: busy, onClick: () => void saveRename() }, tr('save')),
        h('button', { type: 'button', className: 'cb-icon-btn', onClick: cancelRename }, tr('cancel')),
      )
    }

    const row = h('div', { className: archived ? 'cb-thread cb-thread-archived' : 'cb-thread' },
      h('button', {
        type: 'button',
        className: 'cb-thread-open',
        title: tr(archived ? 'treeArchived' : sessionArchived ? 'nativeSessionArchived' : 'openDiscussion'),
        disabled: archived || sessionArchived,
        onClick: () => openSession(thread.sessionId),
      },
      h('span', { className: 'cb-thread-dot', 'aria-hidden': 'true' }),
      h('span', { className: 'cb-thread-caption' },
        h('span', { className: 'cb-thread-title' }, thread.title),
        sessionArchived && !archived && h('span', { className: 'cb-thread-time' }, tr('nativeSessionArchived'))),
      !sessionArchived && h('span', { className: 'cb-thread-time' }, relTime(thread.createdAt))),
      archived
        ? h('button', { type: 'button', className: 'cb-icon-btn', disabled: nodeBusy('restoreThread'), onClick: () => void restoreThread(thread) }, tr('restore'))
        : h(React.Fragment, null,
          sessionArchived || restoring ? h('button', {
            type: 'button', className: 'cb-icon-btn', disabled: nodeBusy('restoreNativeSession') || restoring, 'aria-busy': restoring || undefined,
            onClick: restoreSession,
          }, tr(restoring ? 'restoringNativeSession' : 'restoreNativeSession')) : h('button', {
            type: 'button',
            className: 'cb-icon-btn',
            title: tr('forkThread'),
            'aria-label': tr('forkThread'),
            disabled: busy,
            onClick: () => startFork(thread),
          }, tr('forkThread')),
          h('button', {
            type: 'button',
            className: 'cb-icon-btn',
            title: tr('renameThread'),
            'aria-label': tr('renameThread'),
            disabled: busy || restoring, onClick: () => startRename(thread),
          }, tr('renameThread')),
          h('button', {
            type: 'button',
            className: 'cb-icon-btn',
            title: tr('archiveThread'),
            'aria-label': tr('archiveThread'),
            disabled: nodeBusy('archiveThread') || restoring, onClick: () => void archiveThread(thread),
          }, tr('archive'))),
    )
    return h(React.Fragment, null, row,
      sessionArchived && restoreError && h('p', { className: 'cb-drawer-error', role: 'alert' }, restoreError))
  }

  function DetailTabs({ card, outline, onChange }) {
    const current = outline ? 'outline' : 'overview'
    function handleKey(event) {
      let next
      if (event.key === 'Home') next = 'overview'
      else if (event.key === 'End') next = 'outline'
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = outline ? 'overview' : 'outline'
      else return
      event.preventDefault()
      event.currentTarget.querySelector('[data-detail-tab="' + next + '"]').focus()
      onChange(next)
    }
    return h('div', { className: 'cb-detail-tabs', role: 'tablist', 'aria-label': card.title, onKeyDown: handleKey },
      ['overview', 'outline'].map(tab => h('button', {
        key: tab, type: 'button', role: 'tab', className: 'cb-tab', 'data-detail-tab': tab,
        id: 'cb-tab-' + tab + '-' + card.id, 'aria-controls': 'cb-panel-' + tab + '-' + card.id,
        'aria-selected': tab === current, tabIndex: tab === current ? 0 : -1, onClick: () => onChange(tab),
      }, tr(tab === 'outline' ? 'treeOutline' : 'cardOverview'))))
  }

  function Drawer({ card, inline = false, onOpenCanvas, initialTarget, onTargetRead }) {
    const s = useStore()
    const sheet = React.useRef(null)
    const closeButton = React.useRef(null)
    const cardId = card?.id
    const outline = s.detailTab === 'outline'
    const [selectedNode, setSelectedNode] = React.useState(initialTarget?.nodeId ?? cardId)
    const destination = outline ? selectedNode : cardId
    const returning = s.canvasReturn?.cardId === cardId && s.canvasReturn.nodeId === destination
    // Build the tree on first use, then keep its form mounted until the user leaves this card.
    const [hasOpenedOutline, setHasOpenedOutline] = React.useState(outline)
    const fromNode = React.useRef(Boolean(initialTarget))
    function changeTab(tab) {
      if (tab === 'outline') setHasOpenedOutline(true)
      controller.changeDetailTab(tab)
    }
    React.useEffect(() => {
      const panel = sheet.current
      if (inline || !panel) return
      const doc = panel.ownerDocument
      const board = controller.elements.board
      const tile = board?.querySelector('[data-cb-card="' + CSS.escape(cardId) + '"]')
      const origin = initialTarget?.nodeId
      const preview = origin && (tile?.querySelector('[data-child-node="' + CSS.escape(origin) + '"]') ||
        board?.querySelector('[data-canvas-open="' + CSS.escape(cardId + '/' + origin) + '"]') ||
        (origin === cardId && tile?.querySelector('.cb-child-count')))
      const opener = preview || tile?.querySelector('.cb-note-open')
      if (!fromNode.current) closeButton.current.focus({ preventScroll: true })
      return () => {
        const next = getSnapshot()
        if (next.canvasTarget || next.view === 'split' || next.openCardId !== null || !board?.isConnected) return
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
    const busy = controller.isCardBusy(card.id)
    const check = s.archiveChecks?.[card.id]
    const retryInStatus = check && !check.nodeId && check.outcome !== 'changed' && check.outcome !== 'missing'
    const readOnly = card.status !== 'active' || Boolean(card.pendingAction)
    const busyEdit = !controller.mayWriteCard(card.id, 'update')
    const edit = s.drawerEdit?.card.id === card.id && !readOnly ? s.drawerEdit : null
    const nodes = getNodesFor(card.id)
    const threads = nodes.filter(thread => thread.sessionId || pendingThreadAction(thread))
    const activeThreads = threads.filter(thread => !thread.archivedAt || pendingThreadAction(thread))
    const archivedThreads = threads.filter(thread => thread.archivedAt && !pendingThreadAction(thread))
    const forkSource = s.discussMode === 'fork' ? threads.find(thread => thread.id === s.forkThreadId) : null
    const forkBlocked = forkBlockReason(forkSource, s.archivedSessionIds?.has(forkSource?.sessionId))
    const discussionHint = forkBlocked ? tr(forkBlocked) : s.discussMode === 'fork'
      ? tr('forkHint') : !card.projectPath && tr('discussHintUpgrade')

    return h(React.Fragment, null,
      !inline && h('div', { className: 'cb-drawer-backdrop', onClick: closeDrawer }),
      h(inline ? 'section' : 'aside', {
        ref: sheet,
        onKeyDown: inline ? undefined : handleSheetKey,
        className: inline ? 'cb-detail' : 'cb-drawer',
        id: inline ? 'cb-main-detail' : undefined,
        role: inline ? 'region' : 'dialog',
        'aria-label': card.title,
        style: { '--cb-kind': kindColor(cardGroupId(card, s.groups)) },
      },
        h('header', { className: 'cb-drawer-head' },
          h('div', { className: 'cb-drawer-titles' },
            h(DetailTitle, { key: card.id, card, edit, readOnly, busy: busyEdit }),
            edit?.field === 'title' && s.drawerError && h('div', { className: 'cb-drawer-error', role: 'alert' }, s.drawerError),
            h('div', { className: 'cb-drawer-meta' },
              !readOnly && !edit
                ? h(GroupPicker, { mode:'card', value:cardGroupId(card, s.groups), card })
                : h('span', { className: 'cb-kind' }, groupLabel(cardGroupId(card, s.groups), s.groups)),
              h('time', { dateTime: card.updatedAt }, relTime(card.updatedAt)))),
          !inline && h('button', {
            ref: closeButton,
            type: 'button',
            className: 'cb-icon-btn',
            title: tr('close'),
            'aria-label': tr('close'),
            onClick: closeDrawer,
          }, '✕')),
        h('div', { className: 'cb-drawer-body' },
          edit?.field !== 'body' && h('div', { className: 'cb-note-tools' },
            h(DetailTabs, { card, outline, onChange: changeTab }),
            card.status === 'active' && h('button', { type: 'button', className: 'cb-btn',
              onClick: () => onOpenCanvas(card.id, destination) }, tr(returning ? 'backToCanvas' : 'openCanvas')),
            h(CardActions, { key: card.id, card, busy, showStatusAction: !retryInStatus, hasSessions: threads.some(thread => thread.sessionId) })),
          h(NoteStatusError, { card, error: s.noteErrors[card.id] }),
          h(CardOperationStatus, { card }),
          card.pendingDiscussion && h(Recovery, { key: card.pendingDiscussion.operationId, card }),
          s.drawerError && edit?.field !== 'title' && h('div', { className: 'cb-drawer-error', role: 'alert' }, s.drawerError),
          h('div', { className: 'cb-outline-panel', role: 'tabpanel', hidden: !outline,
            id: 'cb-panel-outline-' + card.id, 'aria-labelledby': 'cb-tab-outline-' + card.id },
            (outline || hasOpenedOutline) && h(IdeaTree, { key: s.outlineVisit, card, threads: nodes, active: outline, initialTarget, onTargetRead, onSelectNode: setSelectedNode })),
          h('div', { className: 'cb-overview-panel', role: 'tabpanel', hidden: outline,
            id: 'cb-panel-overview-' + card.id, 'aria-label': tr('cardOverview') },
          h(Description, { key: card.id, card, editing: edit?.field === 'body', editable: !readOnly, busy: busyEdit }),
          threads.length > 0 && h('section', { className: 'cb-detail-threads' },
            h('h3', { className: 'cb-section-title' }, tr('discussions')),
            activeThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, readOnly, allowOpen: card.status === 'active' })),
            archivedThreads.length > 0
              ? h('button', {
                type: 'button',
                className: 'cb-link',
                'aria-expanded': s.showArchivedThreads,
                onClick: () => set({ showArchivedThreads: !getSnapshot().showArchivedThreads }),
              }, s.showArchivedThreads
                ? tr('hideArchived')
                : tr('showArchived').replace('{n}', String(archivedThreads.length)))
              : null,
            s.showArchivedThreads
              ? archivedThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, archived: true, readOnly }))
              : null),
          card.projectPath && h('div', { className: 'cb-project-actions' },
            h('details', { key: card.id, className: 'cb-project-details' },
              h('summary', null, tr('projectPath')),
              h('div', { className: 'cb-project-path' }, card.projectPath)),
            !readOnly && h('button', { type: 'button', className: 'cb-link', onClick: () => void openProject(card) }, tr('openProject'))))),
        !outline && !readOnly && !card.pendingDiscussion && h('footer', { className: 'cb-drawer-foot' },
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
          h('label', { className: 'cb-discuss-field' },
            h('span', { className: 'cb-section-title' }, tr(forkSource ? 'treeFirstMessage' : 'discussLabel')),
            h('textarea', {
              className: 'cb-textarea cb-drawer-input',
              rows: 2,
              value: s.discussDraft,
              placeholder: tr('discussPlaceholder'),
              title: tr('discussKeys'),
              'aria-keyshortcuts': 'Enter Shift+Enter',
              onChange: (event) => set({ discussDraft: event.target.value }),
              onKeyDown: (event) => {
                if (event.nativeEvent?.isComposing) return
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  if (!forkBlocked) void submitDiscussion()
                }
              },
            })),
          h('div', { className: 'cb-drawer-foot-row' },
            discussionHint && h('span', { className: 'cb-muted cb-small' }, discussionHint),
            h('button', {
              type: 'button',
              className: 'cb-btn cb-btn-primary',
              disabled: !controller.mayWriteCard(card.id, 'discuss') || Boolean(forkBlocked) || s.discussDraft.trim().length === 0,
              onClick: () => void submitDiscussion(),
            }, controller.cardOperation(card.id)?.verb === 'discuss' ? tr('starting') : (s.discussMode === 'fork' ? tr('startFork') : tr('startDiscussion')))))),
    )
  }
  return Drawer
}
