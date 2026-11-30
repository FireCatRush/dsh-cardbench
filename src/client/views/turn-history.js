const endReasons = new Map([
  ['completed', 'turnCompleted'],
  ['aborted', 'turnAborted'],
  ['interrupted', 'turnInterrupted'],
  ['blocked', 'turnBlocked'],
  ['error', 'turnFailed'],
  ['max-tokens', 'turnMaxTokens'],
  ['forked', 'turnForked'],
])

function isRecord(record) {
  return Number.isSafeInteger(record?.seq) && typeof record.text === 'string'
}

function isHistory(data) {
  if (data?.state === 'unbound') return true
  if (!Number.isSafeInteger(data?.cursor) || data.cursor < -1) return false
  if (data.state === 'empty') return true
  const turn = data?.turn
  return data?.state === 'turn' && Number.isSafeInteger(turn?.number) && Number.isSafeInteger(turn.startSeq)
    && Array.isArray(turn.questions) && turn.questions.every(isRecord) && (turn.answer === null || isRecord(turn.answer))
    && (turn.endReason === null || typeof turn.endReason === 'string')
}

export function createTurnHistoryView({ React, tr, controller }) {
  const h = React.createElement

  function endStatus(reason) {
    if (reason === null) return tr('turnNotEnded')
    if (!reason || reason === 'unknown') return tr('turnUnknown')
    const key = endReasons.get(reason)
    return key ? tr(key) : tr('turnOtherReason').replace('{reason}', () => reason)
  }

  function readError(error) {
    if (error?.status === 401) return tr('errAuth')
    switch (error?.code) {
      case 'history_unavailable': return tr('turnUnavailable')
      case 'session_missing': return tr('turnSessionMissing')
      case 'not_found': return tr('turnNodeMissing')
      case 'history_limit': return tr('turnLimit')
      case 'history_invalid': return tr('turnInvalid')
      case 'storage_unavailable': return tr('errStorage')
      default: return tr(error?.cause ? 'errNetwork' : 'turnReadError')
    }
  }

  function TurnText({ record }) {
    return h('p', { className: 'cb-turn-text', 'data-event-seq': record.seq }, record.text)
  }

  function HistoryResult({ data }) {
    if (data.state !== 'turn') {
      const label = data.state === 'unbound' ? 'turnUnbound' : data.inherited ? 'turnInheritedOnly' : 'turnEmpty'
      return h('p', { className: 'cb-turn-empty' }, tr(label))
    }
    const { turn } = data
    return h(React.Fragment, null,
      h('div', { className: 'cb-turn-meta' },
        h('strong', null, tr('turnNumber').replace('{n}', String(turn.number))),
        h('span', null, endStatus(turn.endReason))),
      h('div', { className: 'cb-turn-records' },
        h('h4', null, tr('turnQuestion')),
        turn.questions.length
          ? turn.questions.map(record => h(TurnText, { key: record.seq, record }))
          : h('p', { className: 'cb-turn-empty' }, tr('turnNoQuestion')),
        h('h4', null, tr('turnAnswer')),
        turn.answer
          ? h(TurnText, { record: turn.answer })
          : h('p', { className: 'cb-turn-empty' }, tr('turnNoAnswer'))))
  }

  return function TurnHistory({ cardId, nodeId, hasSession }) {
    const [view, setView] = React.useState(null)
    const current = React.useRef(null)
    React.useEffect(() => () => current.current?.abort(), [])

    function close() {
      current.current?.abort()
      current.current = null
      setView(null)
    }
    async function read() {
      current.current?.abort()
      const request = new AbortController()
      current.current = request
      setView({ phase: 'loading' })
      try {
        const data = await controller.readLatestTurn(cardId, nodeId, request.signal)
        if (request.signal.aborted) return
        setView(isHistory(data) ? { phase: 'ready', data } : { phase: 'error', message: tr('turnInvalid') })
      } catch (error) {
        if (!request.signal.aborted) setView({ phase: 'error', message: readError(error) })
      }
    }
    const expanded = view !== null
    const contentId = 'cb-turn-history-' + nodeId
    return h('section', { className: 'cb-turn-history', 'aria-label': tr('turnLatest') },
      h('header', null,
        h('h3', null, tr('turnLatest')),
        hasSession && h('button', { type: 'button', className: 'cb-link',
          'aria-expanded': expanded, 'aria-controls': expanded ? contentId : undefined,
          onClick: expanded ? close : read }, tr(expanded ? 'turnHide' : 'turnShow'))),
      !hasSession && h('p', { className: 'cb-turn-empty' }, tr('turnUnbound')),
      expanded && h('div', { className: 'cb-turn-content', id: contentId },
        view.phase === 'loading' && h('p', { role: 'status', className: 'cb-turn-empty' }, tr('turnLoading')),
        view.phase === 'error' && h('p', { role: 'alert', className: 'cb-turn-error' }, view.message),
        view.phase === 'ready' && h(HistoryResult, { data: view.data }),
        h('button', { type: 'button', className: 'cb-btn', onClick: read },
          tr(view.phase === 'error' ? 'retry' : 'turnRefresh'))))
  }
}
