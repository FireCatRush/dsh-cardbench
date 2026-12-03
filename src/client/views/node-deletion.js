export function createNodeDeletionView({ React, controller, tr }) {
  const h = React.createElement
  const count = (key, value) => tr(key).replace('{n}', String(value))
  const button = (label, onClick, props) => h('button', { type: 'button', className: 'cb-btn', onClick, ...props }, label)

  function DeletionDialog({ target, journal }) {
    const modal = React.useRef(null)
    const cancel = React.useRef(null)
    const executing = React.useRef(false)
    const [mode, setMode] = React.useState(journal?.mode || 'node')
    const [preview, setPreview] = React.useState(null)
    const [revision, setRevision] = React.useState(0)
    const [error, setError] = React.useState('')
    const [loading, setLoading] = React.useState(true)
    const [working, setWorking] = React.useState(false)
    const [gone, setGone] = React.useState(false)
    const [unconfirmed, setUnconfirmed] = React.useState(null)
    const [hasChildren, setHasChildren] = React.useState(false)
    const plan = journal || unconfirmed || (preview?.mode === mode && preview)
    const root = target.nodeId === target.cardId
    controller.useStore(s => s.operations)
    controller.useStore(s => s.archiveOperations)
    const blocked = !controller.mayWriteCard(target.cardId, 'deleteNode', plan?.token)
    const active = () => controller.getSnapshot().deleteTarget === target
    const close = () => controller.set({ deleteTarget: null })

    React.useLayoutEffect(() => {
      const dialog = modal.current
      dialog.showModal()
      cancel.current.focus()
      return () => dialog.close()
    }, [])

    function describe(failure) {
      const nativeReason = failure.data?.reason || failure.code
      if (nativeReason === 'node_delete_session_busy') return tr('deleteSessionBusy')
      if (nativeReason === 'node_delete_session_unavailable') return tr('deleteSessionUnsupported')
      if (failure.code === 'stale_revision') return tr('deleteScopeChanged')
      if (failure.code === 'not_found') return tr('deleteTargetGone')
      if (failure.code === 'node_delete_pending') {
        const pending = failure.data?.plan
        const hint = tr(pending?.pending ? 'deleteUnfinished' : 'deleteBlocked')
        return failure.data?.message ? hint + ' ' + failure.data.message : hint
      }
      return failure.message || tr('errGeneric')
    }

    React.useEffect(() => {
      if (journal) {
        setPreview(null)
        setUnconfirmed(null)
        return
      }
      if (gone || unconfirmed || executing.current) return
      const request = new AbortController()
      setLoading(true)
      controller.planNodeDeletion(target, mode, request.signal).then(next => {
        if (request.signal.aborted) return
        setPreview(next)
        setHasChildren(next.directChildren > 0)
      }).catch(failure => {
        if (request.signal.aborted) return
        setError(describe(failure))
        if (failure.data?.plan?.pending) void controller.load({ background: true })
        if (failure.code === 'not_found') {
          setGone(true)
          void controller.load({ background: true })
        }
      }).finally(() => { if (!request.signal.aborted) setLoading(false) })
      return () => request.abort()
    }, [target, mode, revision, journal?.token, gone, unconfirmed])

    function choose(next) {
      setPreview(null)
      setError('')
      setLoading(true)
      setMode(next)
    }
    function retryPreview() {
      setError('')
      setPreview(null)
      setLoading(true)
      setRevision(value => value + 1)
    }

    async function confirm() {
      if (!plan || gone || blocked || executing.current) return
      executing.current = true
      setWorking(true)
      setError('')
      try {
        await controller.deleteNode(plan)
        if (!active()) return
        const panel = modal.current.closest('.cb-root')
        close()
        requestAnimationFrame(() => {
          if (!panel?.isConnected || !panel.ownerDocument.hasFocus()) return
          const tree = panel.querySelector('.cb-outline-panel:not([hidden]) .cb-tree-rows')
          const parent = target.parentId && tree?.querySelector('[data-node-id="' + CSS.escape(target.parentId) + '"]')
          if (parent) { parent.click(); parent.focus(); return }
          const next = tree?.querySelector('[aria-selected="true"]') || panel.querySelector('.cb-note-open, .cb-search, [role="tab"][aria-selected="true"]')
          next?.focus({ preventScroll: true })
        })
      } catch (failure) {
        if (!active()) return
        cancel.current?.focus()
        const stale = failure.code === 'stale_revision'
        setError(stale && (journal || failure.data?.reason === 'node_delete_session_changed') ? tr('deletePendingScopeChanged') : describe(failure))
        setPreview(null)
        // The host validates the same token and recognizes a committed deletion after a lost reply.
        setUnconfirmed(!failure.status || failure.status >= 500 ? plan : null)
        if (failure.code === 'not_found') setGone(true)
        else if (stale) {
          setMode(plan.mode)
          setRevision(value => value + 1)
        }
      } finally {
        executing.current = false
        if (active()) setWorking(false)
      }
    }

    const title = tr('deleteNodeQuestion').replace('{title}', () => plan?.title || target.title)
    const path = Array.isArray(plan?.path) ? plan.path.join(' › ') : target.path
    const scope = journal?.mode || mode
    const metric = (label, value) => h('div', null, h('dt', null, tr(label)), h('dd', null, String(value)))
    const radio = (value, label) => h('label', null, h('input', { type: 'radio', name: 'cb-delete-scope',
      checked: mode === value, disabled: working, onChange: () => choose(value) }), tr(label))
    function modalKey(event) {
      event.stopPropagation()
      if (event.key !== 'Tab') return
      const controls = event.currentTarget.querySelectorAll('input:checked:enabled,button:enabled')
      const first = controls[0], last = controls[controls.length - 1]
      if (event.shiftKey && event.target === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus() }
    }
    return h('dialog', { ref: modal, className: 'cb-archive-dialog cb-delete-dialog', role: 'alertdialog',
      'aria-label': title, 'aria-describedby': 'cb-delete-effect',
      onKeyDown: modalKey,
      onCancel: event => { event.preventDefault(); close() } },
      h('h3', null, title),
      !root && path && h('p', { className: 'cb-muted', 'aria-label': tr('treePath') }, path),
      !journal && !unconfirmed && hasChildren && h('fieldset', null, h('legend', null, tr('deleteScope')),
        radio('node', 'deleteOnlyNode'), radio('subtree', 'deleteWholeSubtree')),
      h('div', { id: 'cb-delete-effect', 'aria-live': 'polite' },
        journal && h('p', null, tr('deleteResumeHint')),
        unconfirmed && !journal && h('p', null, tr('deleteLostReply')),
        plan && h(React.Fragment, null,
          root && h('p', null, tr('deleteCardContent')),
          plan.directChildren > 0 && h('p', null, scope === 'subtree' ? tr('deleteSubtreeEffect') :
            count(root ? 'deletePromoteCards' : 'deletePromoteChildren', plan.directChildren)),
          h('dl', { className: 'cb-delete-counts' },
            metric('deleteNodeCount', plan.nodeCount), metric('deleteSessionCount', plan.sessionCount), metric('deleteEdgeCount', plan.edgeCount),
            plan.missingSessionCount > 0 && metric('deleteMissingSessions', plan.missingSessionCount),
            plan.sharedSessionCount > 0 && metric('deleteSharedSessions', plan.sharedSessionCount),
            plan.rewiredEdgeCount > 0 && metric('deleteRewiredEdges', plan.rewiredEdgeCount)),
          h('p', null, tr('deletePermanentHint'))),
        !journal && loading && h('p', { role: 'status' }, tr('deletePreviewLoading'))),
      error && h('p', { className: 'cb-drawer-error', role: 'alert' }, error),
      h('div', { className: 'cb-confirm-actions' },
        button(tr(journal || unconfirmed || working || gone ? 'close' : 'cancel'), close, { ref: cancel }),
        !plan && !loading && !gone && button(tr('deleteRefreshPreview'), retryPreview),
        plan && !gone && button(tr(working ? 'deletingNode' : journal || unconfirmed ? 'resumeDeletion' : 'confirmPermanentDelete'), confirm,
          { className: 'cb-btn cb-delete-confirm', disabled: working || blocked, 'aria-busy': working || undefined,
            title: blocked && !working ? tr('operationUnavailable') : undefined })))
  }

  return function NodeDeletion() {
    const target = controller.useStore(s => s.deleteTarget)
    const deletions = controller.useStore(s => s.deletions)
    return h(React.Fragment, null,
      deletions.length > 0 && h('div', { className: 'cb-delete-notices' },
      deletions.map(plan => h('section', { key: plan.token, className: 'cb-delete-pending', 'aria-label': tr('deletePendingTitle') },
        h('span', null, tr('deletePendingFor').replace('{title}', () => plan.title)),
        button(tr('reviewDeletion'), () => controller.set({ deleteTarget: { cardId: plan.cardId, nodeId: plan.nodeId, title: plan.title } }))))),
      target && h(DeletionDialog, { key: target.cardId + '/' + target.nodeId, target,
        journal: deletions.find(plan => plan.cardId === target.cardId && plan.nodeId === target.nodeId) }))
  }
}
