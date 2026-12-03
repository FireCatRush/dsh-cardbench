// A complete HTTP snapshot contains fresh JSON objects even if the only write
// moved one card. Keep unchanged inputs stable for the tree and canvas selectors.
function sameJson(a, b, depth = 0) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth >= 32) return false
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameJson(item, b[i], depth + 1))
  }
  if (Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.hasOwn(b, key) && sameJson(a[key], b[key], depth + 1))
}

/** Merge writes confirmed since a read started with its authoritative rows. */
export function reconcileRead(records, initial, current) {
  const existing = new Map(current.map(record => [record.id, record]))
  const original = initial === current ? existing : new Map(initial.map(record => [record.id, record]))
  const result = new Map()
  for (const record of records) {
    const prior = existing.get(record.id)
    if (!prior && original.has(record.id)) continue
    const unchanged = prior && prior.rev === record.rev && sameJson(prior, record)
    result.set(record.id, unchanged ? prior : record)
  }
  if (initial !== current) {
    for (const record of current) {
      const fromRead = result.get(record.id)
      if (record !== original.get(record.id) && (!fromRead || record.rev > fromRead.rev)) result.set(record.id, record)
    }
  }
  const rows = [...result.values()]
  return rows.length === current.length && rows.every((row, i) => row === current[i]) ? current : rows
}
