import { randomUUID } from 'node:crypto'
import { DOMAIN } from '../shared/protocol.js'
import { changeCounter } from './board-changes.js'
import { domainSpec, positionKey, publicEdge, publicPosition } from './records.js'

const MAX_EVENTS = 256
const MAX_BYTES = 64 * 1024

/** Encode only the public shape of proven v5 mutations. Every other change is a snapshot boundary. */
function canvasOperation({ table, key, operation, value }) {
  if (operation === 'deleted' && table === 'edges' && typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)) {
    return { table, remove: key }
  }
  if (operation !== 'put' || (table !== 'positions' && table !== 'edges')) return
  if (!domainSpec.tables[table].valueSchema.safeParse(value).success) return
  if (table === 'positions' && key === positionKey(value.id) && Object.keys(value).length === 5) {
    return { table, put: publicPosition(value) }
  }
  if (table === 'edges' && key === value.id && typeof value.directed === 'boolean' &&
      Object.keys(value).length === 6 && Object.keys(value.a).length === 2 && Object.keys(value.b).length === 2) {
    return { table, put: publicEdge(value) }
  }
}

/** Contiguous post-durability events for one Host lifetime, bounded in both count and encoded bytes. */
export function boardHistory() {
  const epoch = randomUUID()
  const durable = changeCounter()
  const events = []
  let bytes = 0

  function clear() {
    events.length = 0
    bytes = 0
  }

  function record(event) {
    if (event?.domain !== DOMAIN.name) return
    try {
      const op = canvasOperation(event)
      if (!op) return clear()
      const json = JSON.stringify(op)
      const size = Buffer.byteLength(json)
      if (size > MAX_BYTES) return clear()
      events.push({ json, size })
      bytes += size
      while (events.length > MAX_EVENTS || bytes > MAX_BYTES) bytes -= events.shift().size
    } catch {
      // A future or malformed event can invalidate a cursor but must never interrupt a durable writer.
      clear()
    } finally {
      durable.changed()
    }
  }

  function cursor(archiveRevision, sequence = durable.revision) {
    return epoch + '.' + sequence + '.' + archiveRevision
  }

  function delta(since, archiveRevision) {
    if (!since) return
    const sequence = Number(since.split('.')[1])
    const count = durable.revision - sequence
    if (!Number.isSafeInteger(sequence) || since !== cursor(archiveRevision, sequence) || count < 1 || count > events.length) return
    return '{"ops":[' + events.slice(-count).map(event => event.json).join(',') + ']}'
  }

  return { record, cursor, delta, clear, get signal() { return durable.signal } }
}
