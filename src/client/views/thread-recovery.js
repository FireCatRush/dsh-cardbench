/** The two actions finish or reverse the same persisted node transition. */
export function createThreadRecovery({ React, tr }) {
  const h = React.createElement
  return function ThreadRecovery({ action, title, busy, onArchive, onRestore }) {
    const archiving = action === 'archive'
    const status = tr(archiving ? 'nodeArchivePending' : 'nodeRestorePending')
    return h('section', { className: 'cb-recovery', 'aria-label': title ? title + ' · ' + status : status },
      title && h('strong', null, title),
      h('p', { role: 'status' }, status),
      h('div', { className: 'cb-drawer-actions' },
        h('button', { type: 'button', className: 'cb-btn cb-btn-primary', disabled: busy,
          onClick: archiving ? onArchive : onRestore }, tr(archiving ? 'finishNodeArchive' : 'finishNodeRestore')),
        h('button', { type: 'button', className: 'cb-btn', disabled: busy,
          onClick: archiving ? onRestore : onArchive }, tr(archiving ? 'cancelNodeArchive' : 'cancelNodeRestore'))))
  }
}
