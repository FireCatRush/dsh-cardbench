// A complete HTTP snapshot contains fresh JSON objects even if the only write
// moved one card. Keep unchanged inputs stable for the tree and canvas selectors.
export function sameJson(a, b, depth = 0, limit = 32) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth >= limit) return false
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameJson(item, b[i], depth + 1, limit))
  }
  if (Array.isArray(b)) return false
  const keys = Object.keys(a)
  // Host measures a block from its own root (0..64), two levels below its card.
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.hasOwn(b, key) && sameJson(a[key], b[key], depth + 1, !depth && key === 'blocks' ? 67 : limit))
}

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)
const validEdgeId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
const endpoint = value => validId(value?.cardId) && validId(value.nodeId) && Object.keys(value).length === 2
const coordinate = value => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER

function validRow(table, row) {
  if (!Number.isSafeInteger(row?.rev) || row.rev < 1) return false
  if (table === 'positions') return Object.keys(row).length === 5 && validId(row.id) && coordinate(row.x) && coordinate(row.y)
    && Number.isSafeInteger(row.z) && row.z >= 0
  return Object.keys(row).length === 6 && validEdgeId(row.id) && endpoint(row.a) && endpoint(row.b) && typeof row.deleted === 'boolean'
    && typeof row.directed === 'boolean' && (row.a.cardId !== row.b.cardId || row.a.nodeId !== row.b.nodeId)
}

/** Stage an ordered batch against the last confirmed tables. Never expose a partial batch. */
export function applyBoardOps(base, ops) {
  if (!Array.isArray(ops) || !ops.length) return null
  const edits = new Map()
  for (const op of ops) {
    if (!op || !['positions', 'edges'].includes(op.table) || Object.keys(op).length !== 2) return null
    const { table } = op
    if (!edits.has(table)) edits.set(table, new Map(base[table].map(row => [row.id, row])))
    const rows = edits.get(table)
    if (Object.hasOwn(op, 'put') && validRow(table, op.put)) {
      const row = op.put, previous = rows.get(row.id)
      if (previous && row.rev <= previous.rev) {
        if (!sameJson(row, previous)) return null
      } else rows.set(row.id, row)
    } else if (table === 'edges' && validEdgeId(op.remove)) rows.delete(op.remove)
    else return null
  }
  const next = { ...base }
  for (const [table, rows] of edits) next[table] = [...rows.values()]
  return next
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
