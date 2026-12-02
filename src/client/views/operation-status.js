const actions = {
  archive: 'cardArchiving', restore: 'cardRestoring', archiveThread: 'nodeArchiving',
  restoreThread: 'nodeRestoring', restoreNativeSession: 'restoringNativeSession',
}
const outcomes = { running: 'checkRunning', pending: 'checkPending', unchanged: 'checkUnchanged',
  changed: 'checkChanged', missing: 'checkMissing', unknown: 'checkUnknown' }
const verbs = { archive: 'archive', restore: 'restore', archiveThread: 'treeArchiveNode', restoreThread: 'treeRestoreNode',
  restoreNativeSession: 'restoreNativeSession' }

export function createCardOperationStatus({ React, controller, tr }) {
  const h = React.createElement
  return function CardOperationStatus({ card, compact = false }) {
    const [failure, setFailure] = React.useState(null)
    const operation = controller.useStore(() => controller.cardOperation(card.id))
    const check = controller.useStore(s => s.archiveChecks?.[card.id])
    const nodeTitle = controller.useStore(s => check?.nodeId && s.threads.find(row => row.id === check.nodeId)?.title)
    const checking = operation?.phase === 'confirming'
    const writing = controller.isCardBusy(card.id)
    const canCheck = !writing || controller.getSnapshot().archiveOperations.includes(operation)
    let label
    if (checking) label = 'checkingArchive'
    else if (check && !writing) label = outcomes[check.outcome] || 'checkUnknown'
    else if (operation) label = actions[operation.verb] || 'cardWriting'
    else if (card.pendingAction) label = 'syncPending'
    const error = failure?.id === card.id && failure.message
    if (!label && !error) return null
    async function act(callback) {
      setFailure(null)
      try { await callback(card.id) }
      catch (reason) { setFailure({ id: card.id, message: reason?.message || tr('errGeneric') }) }
    }
    const target = check?.nodeId && check.nodeId !== card.id ? nodeTitle ?? check.nodeId : card.title
    return h('div', { className: 'cb-operation-status' },
      label && h('span', { role: 'status' }, !compact && check && verbs[check.verb] ? tr(verbs[check.verb]) + ' · ' + target + ' — ' : '', tr(label)),
      error && h('p', { className: 'cb-note-error', role: 'alert' }, error),
      !compact && check && h('div', { className: 'cb-operation-actions' },
        h('button', { type: 'button', className: 'cb-link', disabled: !canCheck,
          onClick: () => void act(controller.checkArchive) }, tr('checkArchiveAgain')),
        ['pending', 'unchanged', 'unknown'].includes(check.outcome) && h('button', { type: 'button', className: 'cb-link',
          disabled: writing, onClick: () => void act(controller.retryArchive) }, tr('retryArchiveRequest'))))
  }
}
