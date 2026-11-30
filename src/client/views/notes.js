export function createNoteViews({ React, controller, tr, format, CardBody, DragHandle }) {
  const h = React.createElement
  const {
    set, useStore, splitNote, createNote, openCard,
    changeNoteStatus, elements, KIND_ORDER, getThreadsFor,
  } = controller
  const { kindLabel, kindColor, relTime } = format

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
    const hasThreads = getThreadsFor(card.id).length > 0
    const label = card.pendingAction
      ? tr(action === 'archive' ? 'retryArchive' : 'retryRestore')
      : tr(action === 'restore' ? 'restore' : (hasThreads ? 'tearWithSessions' : 'tear'))
    return h('button', {
      type: 'button',
      className,
      disabled: s.busy || s.discussBusy || Boolean(card.pendingDiscussion),
      title: card.pendingDiscussion ? tr('pendingDiscussion') : undefined,
      onClick: () => void changeNoteStatus(card, action),
    }, label)
  }

  function NoteStatusError({ card }) {
    const s = useStore()
    const message = s.noteErrors[card.id] || (card.pendingAction ? tr('syncPending') : '')
    return message ? h('p', { className: 'cb-note-error', role: 'alert' }, message) : null
  }

  function NoteCard({ card, arrangement, compact = false, current = false }) {
    const activeThreads = getThreadsFor(card.id).filter(thread => !thread.archivedAt).length

    return h('article', {
      ...arrangement.cardProps(card.id),
      className: compact ? 'cb-note cb-note-compact' : 'cb-note',
      'data-current': current || undefined,
      style: { '--cb-kind': kindColor(card.kind) },
      'aria-label': card.title,
      onClick: (event) => {
        if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) return
        if (!current) openCard(card.id)
      },
    },
    h('div', { className: 'cb-note-head' },
      h('span', { className: 'cb-kind' }, kindLabel(card.kind)),
      h(DragHandle, { ...arrangement.handleProps(card.id), label: tr('moveCard').replace('{title}', card.title) })),
    h('h2', { className: 'cb-note-title' },
      h('button', {
        type: 'button',
        className: 'cb-note-open',
        'aria-current': current ? 'true' : undefined,
        onClick: () => { if (!current) openCard(card.id) },
      }, card.title)),
    card.body || card.blocks?.length ? h(CardBody, { body: card.body, blocks: card.blocks, preview: true }) : null,
    !compact && h(NoteStatusError, { card }),
    h('div', { className: 'cb-note-foot' },
      h('time', { dateTime: card.updatedAt }, relTime(card.updatedAt)),
      activeThreads > 0
        ? h('span', { className: 'cb-thread-count' }, tr('threadCount').replace('{n}', String(activeThreads)))
        : null,
      !compact && h('div', { className: card.pendingAction || card.status === 'archived' ? 'cb-actions cb-actions-visible' : 'cb-actions' },
        h(NoteStatusButton, { card, className: 'cb-icon-btn' }),
      ),
      compact && card.pendingAction ? h('span', { className: 'cb-note-error' }, tr('syncPending')) : null,
    ))
  }
  return { Composer, NoteCard, NoteStatusButton, NoteStatusError }
}
