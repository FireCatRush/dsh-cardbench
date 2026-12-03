import { BOARD_SYNC_HEADERS, BOARD_SYNC_VERSION, BOARD_WAIT_SECONDS, ROUTES } from '../shared/protocol.js'

function isTextRecord(record) {
  return Number.isSafeInteger(record?.seq) && typeof record.text === 'string'
}

function isTurnHistory(data) {
  if (data?.ok !== true) return false
  if (data.state === 'unbound') return true
  if (!Number.isSafeInteger(data.cursor) || data.cursor < -1) return false
  if (data.state === 'empty') return true
  const turn = data.turn
  return data.state === 'turn' && Number.isSafeInteger(turn?.number) && Number.isSafeInteger(turn.startSeq)
    && Array.isArray(turn.questions) && turn.questions.every(isTextRecord) && (turn.answer === null || isTextRecord(turn.answer))
    && (turn.endReason === null || typeof turn.endReason === 'string')
}

export function createTransport(tr) {
  async function request(path, options) {
    let response
    try {
      response = await fetch(path, options)
    } catch (error) {
      if (options?.signal?.aborted) throw error
      const failure = new Error(tr('errNetwork'))
      failure.cause = error
      throw failure
    }
    return response
  }

  async function decode(response, signal) {
    let data = null
    try {
      data = await response.json()
    } catch (error) {
      if (signal?.aborted) throw error
      if (response.ok) throw new Error(tr('errIncompleteResponse'))
      /* a non-JSON body is reported through the status below */
    }
    if (!response.ok) {
      const failure = new Error(response.status === 401 ? tr('errAuth') : (data?.message || data?.error || `HTTP ${response.status}`))
      failure.status = response.status
      failure.code = data?.error
      failure.data = data
      throw failure
    }
    return data
  }

  async function api(path, options) {
    return decode(await request(path, options), options?.signal)
  }

  async function readBoard(etag, signal, nativeStatusFor, watch = false, sync) {
    const deadline = globalThis.AbortSignal?.timeout(12000)
    const readSignal = signal && deadline ? AbortSignal.any([signal, deadline]) : (signal || deadline)
    const query = new URLSearchParams()
    if (nativeStatusFor) query.set('nativeStatusFor', nativeStatusFor)
    else if (sync?.since) query.set('since', sync.since)
    const path = ROUTES.cards + (query.size ? '?' + query : '')
    const headers = etag && !nativeStatusFor ? { 'if-none-match': etag } : {}
    if (sync && !nativeStatusFor) headers[BOARD_SYNC_HEADERS.mode] = BOARD_SYNC_VERSION
    const preference = 'wait=' + BOARD_WAIT_SECONDS
    if (watch) headers.prefer = preference
    const response = await request(path, { cache: 'no-store', headers, signal: readSignal })
    const live = watch && response.headers?.get('preference-applied') === preference
    const mode = response.headers?.get(BOARD_SYNC_HEADERS.mode)
    if (mode && sync && response.ok) {
      const cursor = response.headers.get(BOARD_SYNC_HEADERS.cursor)
      const from = response.headers.get(BOARD_SYNC_HEADERS.from)
      if (!cursor || cursor.length > 256) return { invalid: true }
      if (mode === 'idle') {
        return response.status === 204 && cursor === sync.since && from === null
          ? { mode, cursor, live } : { invalid: true }
      }
      const snapshot = mode === 'snapshot' && from === null
      const delta = mode === 'delta' && from && from === sync.since && cursor !== from
      if (response.status !== 200 || (!snapshot && !delta)) return { invalid: true }
      try { return { mode, cursor, from, data: await decode(response, readSignal), live } }
      catch (error) { if (readSignal?.aborted) throw error; return { invalid: true } }
    }
    if (response.status === 304) return { unchanged: true, live }
    return { data: await decode(response, readSignal), etag: response.headers?.get('etag'), live }
  }

  function messageOf(error) {
    if (error?.status === 401) return tr('errAuth')
    if (error?.code === 'storage_unavailable') {
      return error?.data?.detail ? `${tr('errStorage')}：${error.data.detail}` : tr('errStorage')
    }
    if (error?.code === 'stale_revision') return tr('errStale')
    return error?.message || tr('errGeneric')
  }

  async function readLatestTurn(cardId, nodeId, signal) {
    const query = new URLSearchParams({ cardId, nodeId })
    const data = await api(ROUTES.latestTurn + '?' + query, { cache: 'no-store', signal })
    if (!isTurnHistory(data)) {
      const error = new Error(tr('turnInvalid'))
      error.code = 'history_invalid'
      throw error
    }
    return data
  }

  return { api, messageOf, readBoard, readLatestTurn }
}
