import { activeChildren } from '../board-tree.js'
import { createCardOperationStatus } from './operation-status.js'

export function createNoteViews({ React, controller, tr, format, CardBody, DragHandle, GroupPicker }) {
  const h = React.createElement
  const {
    set, useStore, splitNote, createNote, openCard,
    changeNoteStatus, elements,
  } = controller
  const { kindColor } = format
  const NotePreview = React.memo(CardBody)
  const CardOperationStatus = createCardOperationStatus({ React, controller, tr })

  function Composer() {
    const s = useStore()
    const { title, sizeError } = splitNote(s.composer)
    const ready = Boolean(title) && !sizeError
    const posting = controller.isComposerBusy()

    function submit() {
      if (posting || !ready) return
      void createNote()
    }

    return h('div', { className: 'cb-composer' },
      h('textarea', {
        ref: (element) => {
          elements.composer = element
        },
        className: 'cb-textarea',
        rows: 2,
        value: s.composer,
        placeholder: tr('placeholder'),
        'aria-label': tr('placeholder'),
        'aria-describedby': sizeError ? 'cb-composer-limit' : 'cb-composer-keys',
        'aria-invalid': sizeError ? true : undefined,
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
      sizeError && h('p', { id: 'cb-composer-limit', role: 'status', className: 'cb-note-error' }, sizeError),
      h('div', { className: 'cb-chips' },
        h(GroupPicker, { mode:'composer', value:s.composerKind, onChange:composerKind => set({ composerKind }) }),
        h('span', { id: 'cb-composer-keys', className: 'cb-composer-keys' }, tr('composerKeys')),
        h('button', {
          type: 'button',
          className: 'cb-btn cb-btn-primary',
          disabled: posting || !ready,
          title: tr('stick'),
          onClick: submit,
        }, tr('stick')),
      ),
    )
  }

  function RestoreNoteButton({ card, className, busy, onRestore }) {
    return h('button', {
      type: 'button',
      className,
      disabled: busy || !controller.mayWriteCard(card.id, 'restore'),
      title: card.pendingDiscussion ? tr('pendingDiscussion') : undefined,
      onClick: () => {
        onRestore?.()
        void changeNoteStatus(card, 'restore')
      },
    }, tr(card.pendingAction === 'restore' ? 'retryRestore' : 'restore'))
  }

  function NoteStatusError({ card, error }) {
    const message = error
    return message ? h('p', { className: 'cb-note-error', role: 'alert' }, message) : null
  }

  function ChildPreview({ card, compact }) {
    const children = activeChildren(controller.getBoardTree(card).root)
    if (!children.length) return null
    const open = nodeId => openCard(card.id, { cardId: card.id, nodeId })
    if (compact) return h('button', { type: 'button', className: 'cb-child-count', onClick: () => open(card.id) },
      tr('childCount').replace('{n}', String(children.length)))
    return h('div', { className: 'cb-note-children', role: 'group', 'aria-label': tr('treeChild') },
      h('span', { className: 'cb-child-label' }, tr('childCount').replace('{n}', String(children.length))),
      children.slice(0, 2).map(child => h('button', {
        key: child.id, type: 'button', className: 'cb-child-preview', 'data-child-node': child.id,
        onClick: () => open(child.id), title: child.title,
      }, child.title)),
      children.length > 2 && h('button', { type: 'button', className: 'cb-child-count', onClick: () => open(card.id) },
        tr('remainingChildren').replace('{n}', String(children.length - 2))))
  }

  function NoteCard({ card, threads, busy, canMove, error, timeLabel, localeKey, groupId, groupName, compact = false, canvas = false, current = false }) {
    const activeThreads = threads.filter(thread => thread.sessionId && !thread.archivedAt).length

    return h('article', {
      'data-cb-card': card.id,
      className: compact ? 'cb-note cb-note-compact' : 'cb-note',
      'data-current': current || undefined,
      style: { '--cb-kind': kindColor(groupId) },
      'aria-label': card.title,
      onClick: (event) => {
        const control = event.target.closest('button, a, input, select, textarea, label, summary, [contenteditable], [role="button"], [role="link"], [tabindex]')
        if (event.defaultPrevented || (control && event.currentTarget.contains(control))) return
        if (!current) openCard(card.id)
      },
    },
    h('div', { className: 'cb-note-head' },
      h('h2', { className: 'cb-note-title' },
        h('button', {
          type: 'button',
          className: 'cb-note-open',
          'aria-current': current ? 'true' : undefined,
          onClick: () => { if (!current) openCard(card.id) },
        }, card.title)),
      (!canvas || canMove) && h(DragHandle, {
        canvas, label: tr(canvas ? 'canvasMove' : 'moveCard').replace('{title}', () => card.title),
      })),
    !compact && (card.body || card.blocks?.length) ? h(NotePreview, { body: card.body, blocks: card.blocks, preview: true, localeKey }) : null,
    !canvas && card.status === 'active' && threads.length > 0 && h(ChildPreview, { card, compact }),
    !compact && h(NoteStatusError, { card, error }),
    h(CardOperationStatus, { card, compact: true }),
    h('div', { className: 'cb-note-foot' },
      h('span', { className: 'cb-kind' }, groupName),
      h('time', { dateTime: card.updatedAt }, timeLabel),
      activeThreads > 0
        ? h('span', { className: 'cb-thread-count' }, tr('threadCount').replace('{n}', String(activeThreads)))
        : null,
      !compact && card.status === 'archived' && card.pendingAction !== 'archive' &&
        h(RestoreNoteButton, { card, className: 'cb-icon-btn cb-note-restore', busy }),
    ))
  }
  return { Composer, NoteCard: React.memo(NoteCard), RestoreNoteButton, NoteStatusError, CardOperationStatus, GroupPicker }
}
