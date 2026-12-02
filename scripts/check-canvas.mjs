import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { edgeIdentity, migrateDirectedEdges } from '../src/host/directed-edges.js'

/** Positions and relations have their own revisions, independent of cards and sessions. */
export async function checkCanvas(board) {
  const one = await board.createCard({ title: 'First' }, 'human')
  const two = await board.createCard({ title: 'Second' }, 'human')
  const node = await board.createNode({ id: one.id, nodeId: 'child', title: 'Deep observation' })
  const a = { cardId: one.id, nodeId: node.id }
  const b = { cardId: two.id, nodeId: two.id }
  const c = { cardId: one.id, nodeId: one.id }
  const [created, reversed] = await Promise.all([
    board.addEdge({ a, b, ifRev: 0 }), board.addEdge({ a: b, b: a, ifRev: 0 }),
  ])
  assert.equal(created.changed, true)
  assert.equal(reversed.changed, true)
  const first = created.edge
  assert.notEqual(first.id, reversed.edge.id)
  assert.deepEqual([first.a, first.b, reversed.edge.a, reversed.edge.b], [a, b, b, a])
  assert.deepEqual(await board.addEdge({ a, b, ifRev: 0 }), { edge: first, changed: false })
  await board.addEdge({ a: b, b: c, ifRev: 0 })
  await board.addEdge({ a: c, b: a, ifRev: 0 })
  assert.equal(board.snapshot().edges.length, 4)
  assert.throws(() => board.addEdge({ a, b: a }), { code: 'invalid_payload' })
  await assert.rejects(board.addEdge({ a, b: { cardId: two.id, nodeId: node.id } }), { code: 'invalid_payload' })
  const { edge: removed } = await board.removeEdge({ a, b, ifRev: first.rev })
  assert(removed.deleted)
  assert.deepEqual(await board.removeEdge({ a, b, ifRev: first.rev }), { edge: removed, changed: false })
  assert.deepEqual(board.snapshot().edges.find(edge => edge.id === reversed.edge.id), reversed.edge)
  await assert.rejects(board.addEdge({ a, b, ifRev: first.rev }),
    error => error.code === 'stale_revision' && error.details.edge.rev === removed.rev)
  const { edge: restored } = await board.addEdge({ a, b, ifRev: removed.rev })
  assert.equal(restored.id, first.id)
  assert.equal(restored.deleted, false)
  const archivedNode = await board.setThreadArchived(node.id, node.rev, true)
  await assert.rejects(board.removeEdge({ a, b, ifRev: restored.rev }), { code: 'invalid_payload' })
  await board.setThreadArchived(node.id, archivedNode.rev, false)

  const firstMove = { id: one.id, x: -120.5, y: 0, ifRev: 0 }
  const [left, right] = await Promise.all([board.moveCard(firstMove),
    board.moveCard({ id: two.id, x: 70, y: -20, ifRev: 0 })])
  assert.notEqual(left.z, right.z)
  assert.deepEqual(await board.moveCard(firstMove), left)
  await assert.rejects(board.moveCard({ ...firstMove, y: 1 }),
    error => error.code === 'stale_revision' && error.details.position.x === left.x)
  assert.throws(() => board.moveCard({ ...firstMove, x: Infinity }), { code: 'invalid_payload' })
  assert.equal(board.getCard(one.id).card.rev, one.rev)
  const tearing = board.changeCardStatus(two.id, two.rev, 'archive')
  await assert.rejects(board.removeEdge({ a, b, ifRev: restored.rev }), { code: 'invalid_payload' })
  const archived = await tearing
  await assert.rejects(board.moveCard({ id: two.id, x: 0, y: 0, ifRev: right.rev }), { code: 'invalid_payload' })
  await board.changeCardStatus(two.id, archived.card.rev, 'restore')
  assert.deepEqual(board.snapshot().positions.find(p => p.id === two.id), right)
  assert.deepEqual(board.snapshot().edges.find(e => e.id === restored.id), restored)
  assert.equal(board.getCard(one.id).threads[0].sessionId, null)
  console.log('OK: free positions, cross-card cycles, replay, revision conflicts and archive/restore boundaries')
  await checkUndoAcrossWindows(board, a, b)
  await checkPairMigration()
}

/** Keep Undo tied to the tombstone created by that particular window. A polling
 * refresh must not substitute a new revision into an older undo action. */
async function checkUndoAcrossWindows(board, a, b) {
  const { createBoardController } = await import('../src/client/controller.js')
  const { registerRoutes } = await import('../src/host/routes.js')
  const routes = new Map()
  registerRoutes({ effect: fn => fn(), connection: { fetch: { register: r => routes.set(r.path, r.fetch) } } }, fn => fn(board))
  const originalFetch = globalThis.fetch
  const writes = []
  globalThis.fetch = (path, options) => {
    if (options.body) writes.push(JSON.parse(options.body))
    return routes.get(path)(new Request(new URL(path, 'http://cardbench.test'), options))
  }
  try {
    const first = createBoardController(null, key => key, {})
    const second = createBoardController(null, key => key, {})
    await Promise.all([first.load(), second.load()])
    const removed = await first.changeEdge('removeEdge', a, b)
    assert.equal(removed.changed, true)
    const replay = await second.changeEdge('removeEdge', a, b)
    assert.equal(replay.changed, false)
    assert.equal(replay.edge.rev, removed.edge.rev)
    const reverse = await second.changeEdge('removeEdge', b, a)
    assert.equal(reverse.changed, true)
    assert.notEqual(reverse.edge.id, removed.edge.id)
    assert.equal((await second.changeEdge('addEdge', a, b)).changed, true)
    const newer = await second.changeEdge('removeEdge', a, b)
    assert.equal(newer.edge.rev, removed.edge.rev + 2)
    await first.load()
    assert.equal(first.getSnapshot().edges.find(e => e.id === removed.edge.id).rev, newer.edge.rev)
    assert.equal(await first.changeEdge('addEdge', a, b, removed.edge.rev), null)
    assert.equal(writes.at(-1).ifRev, removed.edge.rev)
    assert.deepEqual(board.snapshot().edges.find(e => e.id === removed.edge.id), newer.edge)
    assert.deepEqual(board.snapshot().edges.find(e => e.id === reverse.edge.id), reverse.edge)
    console.log('OK: concurrent disconnects identify the changing writer; stale undo cannot restore a later tombstone')
  } finally {
    globalThis.fetch = originalFetch
  }
}

/** Upgrade an actual v3 pair key, including a crash after only one direction was saved. */
async function checkPairMigration() {
  const a = { cardId: 'a', nodeId: 'x' }, b = { cardId: 'b', nodeId: 'y' }, c = { cardId: 'c', nodeId: 'c' }
  function pair(a, b, rev, deleted) {
    const keys = [a, b].map(p => JSON.stringify([p.cardId, p.nodeId])).sort()
    const id = createHash('sha256').update(JSON.stringify(keys)).digest('hex')
    return { id, a, b, rev, deleted }
  }
  const active = pair(a, b, 5, false), tomb = pair(a, c, 12, true), other = pair(b, c, 1, false)
  const stored = new Map([active, tomb, other].map(row => [row.id, row]))
  let fail = true
  const edges = {
    get: key => stored.get(key), entries: () => [...stored], delete: key => stored.delete(key),
    put(key, row) {
      if (fail && key === edgeIdentity(b, a).id) throw Error('interrupted upgrade')
      stored.set(key, row)
    },
  }
  const domain = { table: name => name === 'edges' ? edges : undefined }
  await assert.rejects(migrateDirectedEdges(domain), /interrupted upgrade/)
  assert.ok(stored.has(active.id))
  const saved = stored.get(edgeIdentity(a, b).id)
  assert.equal(saved.rev, active.rev)
  stored.set(saved.id, { ...saved, deleted: true, rev: 8 })
  fail = false
  await migrateDirectedEdges(domain)
  assert.equal(stored.size, 6)
  assert.equal(stored.get(saved.id).rev, 8)
  assert.equal(stored.get(edgeIdentity(b, a).id).rev, 5)
  assert.ok([edgeIdentity(a, c), edgeIdentity(c, a)].every(({ id }) => stored.get(id).deleted && stored.get(id).rev === 12))
  assert.ok([edgeIdentity(b, c), edgeIdentity(c, b)].every(({ id }) => !stored.get(id).deleted && stored.get(id).rev === 1))
  assert.ok([active, tomb, other].every(row => !stored.has(row.id)))
  const after = [...stored.values()]
  await migrateDirectedEdges(domain)
  assert.deepEqual([...stored.values()], after)
  console.log('OK: independent ordered edges, editable legacy directions and resumable tombstone migration')
}
