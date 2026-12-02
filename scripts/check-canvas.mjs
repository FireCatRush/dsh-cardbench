import assert from 'node:assert/strict'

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
  assert.equal(reversed.changed, false)
  const first = created.edge
  assert.deepEqual(first, reversed.edge)
  await board.addEdge({ a: b, b: c, ifRev: 0 })
  await board.addEdge({ a: c, b: a, ifRev: 0 })
  assert.equal(board.snapshot().edges.length, 3)
  assert.throws(() => board.addEdge({ a, b: a }), { code: 'invalid_payload' })
  await assert.rejects(board.addEdge({ a, b: { cardId: two.id, nodeId: node.id } }), { code: 'invalid_payload' })
  const { edge: removed } = await board.removeEdge({ a, b, ifRev: first.rev })
  assert(removed.deleted)
  assert.deepEqual(await board.removeEdge({ a: b, b: a, ifRev: first.rev }), { edge: removed, changed: false })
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
    const replay = await second.changeEdge('removeEdge', b, a)
    assert.equal(replay.changed, false)
    assert.equal(replay.edge.rev, removed.edge.rev)
    assert.equal((await second.changeEdge('addEdge', a, b)).changed, true)
    const newer = await second.changeEdge('removeEdge', a, b)
    assert.equal(newer.edge.rev, removed.edge.rev + 2)
    await first.load()
    assert.equal(first.getSnapshot().edges.find(e => e.id === removed.edge.id).rev, newer.edge.rev)
    assert.equal(await first.changeEdge('addEdge', a, b, removed.edge.rev), null)
    assert.equal(writes.at(-1).ifRev, removed.edge.rev)
    assert.deepEqual(board.snapshot().edges.find(e => e.id === removed.edge.id), newer.edge)
    console.log('OK: concurrent disconnects identify the changing writer; stale undo cannot restore a later tombstone')
  } finally {
    globalThis.fetch = originalFetch
  }
}
