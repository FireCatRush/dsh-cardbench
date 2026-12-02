import { createHash } from 'node:crypto'
import { pendingThreadAction } from '../shared/thread-status.js'
import { coordinate, endpoint, requireId } from './records.js'
import { BoardError, invalid } from './errors.js'
import { writableCard } from './tree.js'

function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function edgeIdentity(a, b) {
  const keys = [a, b].map(p => JSON.stringify([p.cardId, p.nodeId]))
  const ordered = keys[0] < keys[1] ? [a, b] : [b, a]
  return { id: digest(JSON.stringify(keys.sort())), a: ordered[0], b: ordered[1] }
}

function checkBaseRevision(current, expected, field) {
  if (!Number.isSafeInteger(expected) || expected < 0) invalid('invalid starting revision')
  if ((current?.rev ?? 0) !== expected) {
    throw new BoardError(409, 'stale_revision', { [field]: current ?? null })
  }
}

/** Card layout and graph edits share the corresponding card's archive lock. */
export function createCanvas(domain, cards, threads, withLock) {
  const edges = domain.table('edges')
  const positions = domain.table('positions')
  let topLayer = 0
  for (const [, position] of positions?.entries() ?? []) topLayer = Math.max(topLayer, position.z)

  function checkEndpoint({ cardId, nodeId }) {
    writableCard(cards, cardId)
    const node = threads.get(nodeId)
    if (!node && nodeId === cardId) return
    if (!node || node.cardId !== cardId || node.archivedAt || pendingThreadAction(node)) invalid('choose an active node on its own card')
  }

  function changeEdge(input, deleted) {
    const a = endpoint(input?.a)
    const b = endpoint(input?.b)
    if (a.cardId === b.cardId && a.nodeId === b.nodeId) invalid('choose two different endpoints')
    const identity = edgeIdentity(a, b)
    const { id } = identity
    async function write() {
      checkEndpoint(a)
      checkEndpoint(b)
      const current = edges.get(id)
      if ((current?.deleted ?? true) === deleted) return { edge: current ?? null, changed: false }
      if (input.ifRev !== undefined) checkBaseRevision(current, input.ifRev, 'edge')
      const edge = { ...identity, rev: (current?.rev ?? 0) + 1, deleted }
      await edges.put(id, edge)
      return { edge, changed: true }
    }
    // Always acquire two different card locks in the same order, including reverse requests.
    const [first, second] = [a.cardId, b.cardId].sort()
    return withLock(first, first === second ? write : () => withLock(second, write))
  }

  return {
    snapshot: () => ({
      edges: Array.from(edges?.entries() ?? [], ([, edge]) => edge),
      positions: Array.from(positions?.entries() ?? [], ([, position]) => position),
    }),
    addEdge: input => changeEdge(input, false),
    removeEdge: input => changeEdge(input, true),
    moveCard(input) {
      const id = requireId(input?.id)
      const x = coordinate(input.x)
      const y = coordinate(input.y)
      const key = digest(id)
      return withLock(id, async () => {
        writableCard(cards, id)
        const current = positions.get(key)
        if (current && current.x === x && current.y === y) return current
        checkBaseRevision(current, input.ifRev, 'position')
        const position = { id, x, y, z: ++topLayer, rev: (current?.rev ?? 0) + 1 }
        await positions.put(key, position)
        return position
      })
    },
  }
}
