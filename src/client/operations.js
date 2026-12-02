// A write reserves all of its resources synchronously. Replacing a frozen snapshot
// gives React a stable per-operation selection for the entire request or check.
export function createOperations(publish) {
  let snapshot = Object.freeze({})
  const lifetime = new AbortController()
  function update(resources, record) {
    const next = { ...snapshot }
    for (const key of resources) {
      if (record) next[key] = record
      else delete next[key]
    }
    snapshot = Object.freeze(next)
    publish(snapshot)
  }
  async function run(resources, details, task) {
    if (lifetime.signal.aborted || resources.some(key => snapshot[key])) return
    let record = Object.freeze({ ...details, phase: details.phase || 'requesting' })
    update(resources, record)
    try {
      lifetime.signal.throwIfAborted()
      return await task({
        signal: lifetime.signal,
        setPhase(phase) {
          if (lifetime.signal.aborted || record.phase === phase) return
          record = Object.freeze({ ...record, phase })
          update(resources, record)
        },
      })
    } finally {
      if (!lifetime.signal.aborted) update(resources)
    }
  }
  function dispose() {
    lifetime.abort()
    snapshot = Object.freeze({})
    publish(snapshot)
  }
  return { run, signal: lifetime.signal, dispose }
}
