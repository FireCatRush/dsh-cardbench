import { createHash } from 'node:crypto'

const hash = value => createHash('sha256').update(value).digest('hex')
const arcKey = (pair, direction) => hash('cardbench-arc/' + pair + '/' + direction)

/** V3's symmetric key and V4's two directional keys identify different relations. */
export function edgeIdentity(a, b, directed = true) {
  const first = JSON.stringify([a.cardId, a.nodeId])
  const second = JSON.stringify([b.cardId, b.nodeId])
  const forward = first < second
  const pair = hash(JSON.stringify(forward ? [first, second] : [second, first]))
  if (directed) return { id: arcKey(pair, forward ? 0 : 1), a, b, directed: true }
  return { id: pair, a: forward ? a : b, b: forward ? b : a, directed: false }
}

function undirected(pair) {
  return { ...pair, ...edgeIdentity(pair.a, pair.b, false) }
}

/** Preserve the representation already approved or written. Only a partially
 * completed V4 upgrade needs to finish expanding a V3 pair into both directions. */
export async function migrateRelations(domain) {
  const jobs = domain.table('deletions')
  const approvedArcs = new Set()
  for (const [key, job] of jobs?.entries() ?? []) {
    if (job.edgeFormat === 'directed') {
      for (const id of job.removes.edges) approvedArcs.add(id)
      for (const row of job.puts.edges) approvedArcs.add(row.id)
    } else if (job.edgeFormat === undefined) {
      // A V3 job already holds the symmetric keys and counts, even if its
      // local phase removed the original rows before the process stopped.
      await jobs.put(key, { ...job, edgeFormat: 'mixed',
        puts: { ...job.puts, edges: job.puts.edges.map(undirected) },
      })
    }
  }
  const edges = domain.table('edges')
  for (const [key, pair] of edges?.entries() ?? []) {
    if (pair.directed !== undefined) continue
    const plain = undirected(pair)
    if (plain.id !== key) throw new Error('a legacy edge has an inconsistent pair key')
    const arcs = [edgeIdentity(pair.a, pair.b), edgeIdentity(pair.b, pair.a)]
    if (arcs.some(arc => approvedArcs.has(arc.id) || edges.get(arc.id))) {
      for (const arc of arcs) {
        const existing = edges.get(arc.id)
        if (!existing) await edges.put(arc.id, { ...pair, ...arc })
        else if (!existing.directed) throw new Error('a legacy edge occupies a directional key')
      }
      await edges.delete(key)
    } else {
      await edges.put(key, plain)
    }
  }
}
