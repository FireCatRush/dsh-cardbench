export function createNoteViews({ React, controller, tr, format, CardBody, DragHandle }) {
  const h = React.createElement
  const {
    set, useStore, splitNote, createNote, openCard,
    changeNoteStatus, elements, KIND_ORDER,
  } = controller
  const { kindLabel, kindColor } = format
  const NotePreview = React.memo(CardBody)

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
          elements.composer = element
        },
        className: 'cb-textarea',
        rows: 2,
        value: s.composer,
        placeholder: tr('placeholder'),
        'aria-label': tr('placeholder'),
        'aria-describedby': 'cb-composer-keys',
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
        h('div', { className: 'cb-composer-kinds', role: 'group', 'aria-label': tr('kindHint') },
          (s.kinds.length > 0 ? s.kinds : KIND_ORDER).map((kind) => h('button', {
            key: kind,
            type: 'button',
            className: 'cb-chip',
            'aria-pressed': s.composerKind === kind,
            onClick: () => set({ composerKind: kind }),
          }, kindLabel(kind)))),
        h('span', { id: 'cb-composer-keys', className: 'cb-composer-keys' }, tr('composerKeys')),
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

  function RestoreNoteButton({ card, className, busy }) {
    return h('button', {
      type: 'button',
      className,
      disabled: busy || Boolean(card.pendingDiscussion),
      title: card.pendingDiscussion ? tr('pendingDiscussion') : undefined,
      onClick: () => void changeNoteStatus(card, 'restore'),
    }, tr(card.pendingAction === 'restore' ? 'retryRestore' : 'restore'))
  }

  function NoteStatusError({ card, error }) {
    const message = error || (card.pendingAction ? tr('syncPending') : '')
    return message ? h('p', { className: 'cb-note-error', role: 'alert' }, message) : null
  }

  function NoteCard({ card, threads, busy, error, timeLabel, localeKey, compact = false, current = false }) {
    const activeThreads = threads.filter(thread => !thread.archivedAt).length

    return h('article', {
      'data-cb-card': card.id,
      className: compact ? 'cb-note cb-note-compact' : 'cb-note',
      'data-current': current || undefined,
      style: { '--cb-kind': kindColor(card.kind) },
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
      h(DragHandle, { label: tr('moveCard').replace('{title}', card.title) })),
    !compact && (card.body || card.blocks?.length) ? h(NotePreview, { body: card.body, blocks: card.blocks, preview: true, localeKey }) : null,
    !compact && h(NoteStatusError, { card, error }),
    compact && card.pendingAction ? h('span', { className: 'cb-note-error' }, tr('syncPending')) : null,
    h('div', { className: 'cb-note-foot' },
      h('span', { className: 'cb-kind' }, kindLabel(card.kind)),
      h('time', { dateTime: card.updatedAt }, timeLabel),
      activeThreads > 0
        ? h('span', { className: 'cb-thread-count' }, tr('threadCount').replace('{n}', String(activeThreads)))
        : null,
      !compact && card.status === 'archived' && card.pendingAction !== 'archive' &&
        h(RestoreNoteButton, { card, className: 'cb-icon-btn cb-note-restore', busy }),
    ))
  }
  return { Composer, NoteCard: React.memo(NoteCard), RestoreNoteButton, NoteStatusError }
}
