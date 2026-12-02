import { createHash } from 'node:crypto'

const hash = value => createHash('sha256').update(value).digest('hex')
// V3 deletion journals can contain only a pair key after its row is gone.
// Deriving both directional keys from it keeps those approvals replayable.
const arcKey = (pair, direction) => hash('cardbench-arc/' + pair + '/' + direction)

export function edgeIdentity(a, b) {
  const first = JSON.stringify([a.cardId, a.nodeId])
  const second = JSON.stringify([b.cardId, b.nodeId])
  const pair = hash(JSON.stringify(first < second ? [first, second] : [second, first]))
  return { id: arcKey(pair, first < second ? 0 : 1), a, b, directed: true }
}

function expandPair(pair) {
  const { a, b } = pair
  return [
    { ...pair, ...edgeIdentity(a, b) },
    { ...pair, ...edgeIdentity(b, a) },
  ]
}

/** Finish the v3-to-v4 conversion before readers or writers can use this domain.
 * Each record is independently repeatable after interruption, including tombstones. */
export async function migrateDirectedEdges(domain) {
  const jobs = domain.table('deletions')
  for (const [key, job] of jobs?.entries() ?? []) {
    if (job.edgeFormat === 'directed') continue
    // Preserve the originally confirmed token, receipts, native phase and target identities.
    await jobs.put(key, { ...job, edgeFormat: 'directed',
      view: { ...job.view, edgeCount: job.view.edgeCount * 2, rewiredEdgeCount: job.view.rewiredEdgeCount * 2 },
      puts: { ...job.puts, edges: job.puts.edges.flatMap(expandPair) },
      removes: { ...job.removes, edges: job.removes.edges.flatMap(pair => [arcKey(pair, 0), arcKey(pair, 1)]) },
    })
  }
  const edges = domain.table('edges')
  for (const [key, pair] of edges?.entries() ?? []) {
    if (pair.directed) continue
    for (const arc of expandPair(pair)) {
      // A previous run can have committed one or both independent records already.
      const existing = edges.get(arc.id)
      if (!existing) await edges.put(arc.id, arc)
      else if (!existing.directed) throw new Error('a legacy edge occupies a directional key')
    }
    await edges.delete(key)
  }
}
