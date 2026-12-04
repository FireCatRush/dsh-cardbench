import { applyBoardOps, reconcileRead, sameJson } from './board-read.js'

/** One read order for visible waits, refreshes, local receipts and archive verification. */
export function createBoardReplica({ readBoard, state, snapshot, publish, errorMessage }) {
  let serial = 0, accepted = 0, lastFull = 0, generation = 0
  let cursor, etag, confirmed, active, foreground
  let disposed = false
  const pending = new Map()
  const lifetime = new AbortController()
  const localWrite = Symbol('board write')

  function ticket() { return { order: ++serial, initial: state() } }
  function current(read) { return !disposed && read.order >= accepted }

  function invalidate() {
    cursor = etag = confirmed = undefined
    pending.clear()
    active?.abort(localWrite)
  }

  function acceptFull(data, read, result = {}, started = read.order) {
    if (!current(read)) return
    const clean = snapshot(data, read.initial, started)
    accepted = read.order
    lastFull = read.order
    generation++
    pending.clear()
    if (!clean) { invalidate(); return }
    cursor = result.cursor
    etag = result.etag
    confirmed = cursor ? { positions: state().positions, edges: state().edges } : undefined
    // An independent archive read can supersede a wait blocked at the old cursor.
    if (active?.order < read.order) active.abort()
  }

  function acceptArchive(data, read) {
    if (disposed || read.order < lastFull) return false
    if (current(read)) acceptFull(data, read)
    else {
      // Newer canvas batches carry no native archive facts. Keep their positions and
      // edges while accepting the independent verification of the same binding.
      const { positions, edges } = state()
      acceptFull({ ...data, positions, edges }, { order: ++serial, initial: { ...read.initial, positions, edges } }, {}, read.order)
    }
    return true
  }

  function beginWrite() { return { generation, confirmed } }

  // POST receipts make the next gesture usable immediately. Only GET advances cursor.
  function acceptRow(table, row, write) {
    if (!row || disposed) return false
    const rows = state()[table], shown = rows.find(item => item.id === row.id)
    if (sameJson(shown, row)) return true
    const before = write.confirmed?.[table].find(item => item.id === row.id)
    const now = confirmed?.[table].find(item => item.id === row.id)
    if (write.generation !== generation || before !== now) return false
    if (shown && shown.rev >= row.rev) return shown.rev > row.rev
    if (confirmed) {
      pending.set(table + ':' + row.id, { table, row })
      active?.abort(localWrite)
    } else invalidate()
    const next = shown ? rows.map(item => item === shown ? row : item) : [...rows, row]
    publish({ [table]: next })
    return true
  }

  function acceptDelta(result) {
    const next = applyBoardOps(confirmed, result.data?.ops)
    if (!next) return false
    for (const { table, row } of pending.values()) {
      const actual = next[table].find(item => item.id === row.id)
      if (!actual || (actual.rev <= row.rev && !sameJson(actual, row))) return false
    }
    const patch = {}
    for (const table of ['positions', 'edges']) {
      if (next[table] === confirmed[table]) continue
      const shown = state()[table]
      next[table] = reconcileRead(next[table], shown, shown)
      if (next[table] !== shown) patch[table] = next[table]
    }
    confirmed = next
    cursor = result.cursor
    // A put followed by physical removal can leave both old and new lookups absent.
    if (result.data.ops.some(op => Object.hasOwn(op, 'remove'))) generation++
    pending.clear()
    if (Object.keys(patch).length) publish(patch)
    return true
  }

  async function perform({ background, signal, watch, force }) {
    if (!background) publish({ phase: 'loading', error: null })
    const wantsSnapshot = !!force || !background
    while (!disposed && !signal?.aborted) {
      const read = ticket(), request = new AbortController()
      request.order = read.order
      active?.abort()
      active = request
      const cancellation = AbortSignal.any([request.signal, lifetime.signal, ...(signal ? [signal] : [])])
      let strong = wantsSnapshot
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const since = strong ? undefined : cursor
          const result = await readBoard(strong ? undefined : etag, cancellation, undefined, !!watch, { since })
          cancellation.throwIfAborted()
          if (!current(read)) return true
          if (result.mode === 'snapshot' || (!result.mode && !result.invalid && !result.unchanged)) {
            acceptFull(result.data, read, result)
            return result.live
          }
          if (result.mode === 'delta' && confirmed && since === cursor && result.from === cursor && acceptDelta(result)) {
            accepted = read.order
            return result.live
          }
          if ((result.mode === 'idle' && since && since === cursor && !pending.size) ||
            (result.unchanged && !strong && !since && etag)) {
            accepted = read.order
            if (state().phase !== 'ready') publish({ phase: 'ready', error: null })
            return result.live
          }
          // Bad base, malformed batch, missed event, or contradictory receipt. Recover once.
          cursor = etag = confirmed = undefined
          pending.clear()
          strong = true
        }
        throw new Error(errorMessage())
      } catch (error) {
        // A write interrupts an obsolete wait. An explicit snapshot still owes its caller a full read.
        if (wantsSnapshot && active === request && request.signal.reason === localWrite) continue
        if (cancellation.aborted || !current(read)) return true
        // A transport interruption may span a Host restart or a missed storage notification.
        cursor = etag = confirmed = undefined
        if (!background || !state().cards.length) publish({ phase: 'error', error: errorMessage(error) })
        return false
      } finally { if (active === request) active = undefined }
    }
    return false
  }

  async function load(options = {}) {
    if (disposed) return false
    while (foreground) {
      await foreground
      if (disposed || options.signal?.aborted) return false
      if (options.background && !options.force) return true
    }
    const reading = perform(options)
    if (options.background && !options.force) return reading
    foreground = reading
    try { return await reading }
    finally { if (foreground === reading) foreground = undefined }
  }

  return { ticket, acceptArchive, beginWrite, acceptRow, invalidate, load,
    sameGeneration(write) { return write.generation === generation },
    supersede() { lastFull = accepted = ++serial; generation++; invalidate() },
    dispose() { disposed = true; invalidate(); lifetime.abort() },
  }
}
