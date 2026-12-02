/** Keep recovery visible on the board even after reloading or switching nodes. */
export function createDiscussionRecovery({ React, controller, tr }) {
  const h = React.createElement
  return function DiscussionRecovery({ card }) {
    const pending = card.pendingDiscussion
    const [confirm, setConfirm] = React.useState(false)
    controller.useStore(s => s.operations)
    const busy = controller.isCardBusy(card.id)
    const uncertainFork = pending.mode === 'fork' && pending.phase === 'allocating'
    return h('section', { className: 'cb-recovery', 'aria-label': tr('pendingDiscussion') },
      h('strong', null, tr('pendingDiscussion')),
      h('p', null, tr(uncertainFork ? 'checkFork' : pending.phase === 'rejected' ? 'promptRejected' : 'continuePending')),
      h('div', { className: 'cb-drawer-actions' },
        !uncertainFork && h('button', { type: 'button', className: 'cb-btn cb-btn-primary', disabled: busy,
          onClick: () => void controller.recoverDiscussion(card, 'resume') }, tr('resumeAttempt')),
        h('button', { type: 'button', className: 'cb-btn', disabled: busy, onClick: () => {
          if (confirm) { setConfirm(false); void controller.recoverDiscussion(card, 'dismiss') }
          else setConfirm(true)
        } }, tr(confirm ? 'confirmDismiss' : 'dismissAttempt')),
        confirm && h('button', { type: 'button', className: 'cb-link', onClick: () => setConfirm(false) }, tr('cancel'))))
  }
}
