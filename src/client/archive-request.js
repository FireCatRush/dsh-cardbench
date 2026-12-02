import { ROUTES } from '../shared/protocol.js'
import { pendingThreadAction } from '../shared/thread-status.js'

// Releasing a browser request only stops waiting for its receipt. The Host may
// already have queued the command behind another write to this card.
async function bounded(request, signal, timeout) {
  signal?.throwIfAborted()
  const controller = new AbortController()
  let interrupt
  const interrupted = new Promise((_, reject) => { interrupt = reject })
  function stop(reason) {
    controller.abort(reason)
    interrupt(reason)
  }
  const cancel = () => stop(signal.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => stop(new DOMException('Timed out waiting for DSH', 'TimeoutError')), timeout)
  try {
    const response = Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return request(controller.signal)
    })
    return await Promise.race([interrupted, response])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

function sameBinding(target, row) {
  return row?.id === target.record.id && Number.isSafeInteger(row.rev) &&
    (target.kind === 'card' || (row.cardId === target.record.cardId && row.sessionId === target.record.sessionId))
}

function stateOf(target, row) {
  if (target.kind === 'card') return { status: row.status, pending: row.pendingAction }
  return { status: row.archivedAt ? 'archived' : 'active', pending: pendingThreadAction(row) }
}

export function archiveOutcomeFor(target, row, snapshot) {
  const { kind, record, action } = target
  const cardId = kind === 'card' ? record.id : record.cardId
  if (snapshot.archiveOperations?.some(op => op.cardId === cardId)) return 'running'
  if (!row) return 'missing'
  if (!sameBinding(target, row)) return 'changed'
  if (row.rev < record.rev) return 'unknown'
  const { status, pending } = stateOf(target, row)
  if (pending) return pending === action ? 'pending' : 'changed'
  if (kind === 'native') {
    const native = snapshot.nativeArchiveStatus
    if (native?.nodeId !== record.id || native.sessionId !== record.sessionId || typeof native.archived !== 'boolean') return 'unknown'
    if (!native.archived) return 'confirmed'
  } else if (status === (action === 'archive' ? 'archived' : 'active')) return 'confirmed'
  return row.rev === record.rev ? 'unchanged' : 'changed'
}

/** A single POST, bounded observation and an independently repeatable read-only check. */
export function createArchiveRequests({ api, readBoard, writeTimeout = 15000, readTimeout = 6500 }) {
  async function check(target, { signal } = {}) {
    try {
      const nativeId = target.kind === 'native' ? target.record.id : undefined
      const { data: snapshot } = await bounded(s => readBoard(undefined, s, nativeId), signal, readTimeout)
      if (signal?.aborted) return { outcome: 'cancelled', verified: false }
      const rows = target.kind === 'card' ? snapshot?.cards : snapshot?.threads
      if (!Array.isArray(snapshot?.cards) || !Array.isArray(rows) ||
        (snapshot.archiveOperations !== undefined && !Array.isArray(snapshot.archiveOperations))) {
        return { outcome: 'unknown', verified: false }
      }
      const row = rows.find(candidate => candidate.id === target.record.id)
      return { outcome: archiveOutcomeFor(target, row, snapshot), row, snapshot, verified: true }
    } catch (error) {
      return { outcome: signal?.aborted ? 'cancelled' : 'unknown', error, verified: false }
    }
  }

  async function run(target, { signal, onChecking, onWriteEnd } = {}) {
    const { kind, record, action } = target
    const verb = kind === 'native' ? 'restoreNativeSession' : kind === 'thread' ? action + 'Thread' : action
    let confirmed = false
    try {
      const data = await bounded(s => api(ROUTES.dispatch, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: s,
        body: JSON.stringify({ verb, payload: { id: record.id }, ifRev: record.rev }),
      }), signal, writeTimeout)
      if (signal?.aborted) return { outcome: 'cancelled', verified: false }
      const row = kind === 'card' ? data?.card : data?.thread
      // DSH can acknowledge unarchive even when the native session no longer
      // exists. Only the independent status read checks that binding's identity.
      if (kind !== 'native' && data?.ok && sameBinding(target, row) && row.rev >= record.rev) {
        const { status, pending } = stateOf(target, row)
        confirmed = !pending && status === (action === 'archive' ? 'archived' : 'active')
      }
      if (confirmed) return { outcome: 'confirmed', row, verified: false }
    } catch (error) {
      if (signal?.aborted) return { outcome: 'cancelled', verified: false }
      // A structured Host rejection has a definitive cause and often a newer row.
      if (error?.status === 401 || error?.status === 403 ||
        (error?.status >= 400 && error.status < 500 && error.data?.ok === false && error.code)) throw error
    } finally {
      onWriteEnd?.(confirmed)
    }
    if (signal?.aborted) return { outcome: 'cancelled', verified: false }
    onChecking?.()
    return check(target, { signal })
  }
  return { run, check }
}
