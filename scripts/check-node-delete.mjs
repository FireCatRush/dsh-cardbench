import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { createBoard } from '../src/host/board.js'
import { projectPathFor } from '../src/host/discussions.js'
import { domainSpec } from '../src/host/records.js'

// Keep records across board instances and validate the same JSON boundary as DSH.
function fixture() {
  const tables = new Map()
  const state = { busy: false, fail: null }
  function table(name) {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const get = id => data.has(id) ? JSON.parse(data.get(id)) : undefined
    function put(id, row) {
      domainSpec.tables[name].valueSchema.parse(row)
      data.set(id, JSON.stringify(row))
    }
    return { get, put, entries: () => [...data.keys()].map(id => [id, get(id)]),
      update(id, fn) { const row = fn(get(id)); put(id, row); return row },
      delete(id) { return data.delete(id) },
      deleteMany(ids) {
        if (state.fail === name) { state.fail = null; throw Error('interrupted deletion batch') }
        return ids.filter(id => data.delete(id)).length
      },
    }
  }
  const services = {
    sessions: { get() {} }, sessionPersistence: { stat: id => state.stat?.(id), open() { assert.fail('unexpected native file open') } },
    workspaceRegistry: { list: () => [], pinnedSessionIds: [], archivedSessionIds: [] },
  }
  const ctx = { get: name => services[name], waterfall: () => {
    state.activity?.()
    return state.busy ? ['active'] : []
  } }
  return { state, table, services, open: () => createBoard(ctx, { table }) }
}

export async function checkNodeDeletion() {
  const data = fixture()
  let board = data.open()
  const card = await board.createCard({ title: 'Gone root', body: 'secret root body', groupId: 'reference' }, 'human')
  const external = await board.createCard({ title: 'External' }, 'human')
  const add = (nodeId, parentThreadId = card.id) => board.createNode({ id: card.id, nodeId, parentThreadId, title: nodeId })
  await add('first')
  await add('grandchild', 'first')
  await add('leaf', 'grandchild')
  await add('second')
  await add('second-descendant', 'second')
  const threads = data.table('threads')
  threads.update('first', row => ({ ...row, sessionId: 'shared', operationId: 'first-op' }))
  const other = await board.createNode({ id: external.id, nodeId: 'other', title: 'Other' })
  threads.update(other.id, row => ({ ...row, sessionId: 'shared' }))
  const ep = nodeId => ({ cardId: card.id, nodeId })
  const outside = { cardId: external.id, nodeId: external.id }
  const touch = await board.addEdge({ a: ep(card.id), b: outside })
  const keep = await board.addEdge({ a: ep('leaf'), b: outside })
  const keepInternal = await board.addEdge({ a: ep('first'), b: ep('second') })
  const tombstone = await board.addEdge({ a: ep('first'), b: outside })
  await board.removeEdge({ a: ep('first'), b: outside, ifRev: tombstone.edge.rev })
  await board.setThreadArchived('second', threads.get('second').rev, true)
  await board.moveCard({ id: card.id, x: 4, y: 6, ifRev: 0 })
  const params = { cardId: card.id, nodeId: card.id, mode: 'node' }
  const stale = await board.planNodeDeletion(params)
  await add('third')
  await assert.rejects(board.deleteNode(stale), { code: 'stale_revision' })
  const preview = await board.planNodeDeletion(params)
  assert.deepEqual([preview.nodeCount, preview.directChildren, preview.edgeCount, preview.rewiredEdgeCount], [1,3,1,2])
  data.state.fail = 'threads'
  await assert.rejects(board.deleteNode(preview), e => e.code === 'node_delete_pending' && e.details.plan.token === preview.token)
  board = data.open()
  assert.equal(board.snapshot().deletions[0].token, preview.token)
  await assert.rejects(board.updateCard('first', data.table('cards').get('first').rev, { title: 'during deletion' }), { code: 'node_delete_pending' })
  await assert.rejects(board.planNodeDeletion({ cardId: external.id, nodeId: external.id, mode: 'subtree' }), { code: 'node_delete_pending' })
  await board.updateCard(external.id, external.rev, { title: 'Allowed on another card' })
  const independent = await board.createCard({ title: 'Independent deletion' }, 'human')
  const disjoint = await board.planNodeDeletion({ cardId: independent.id, nodeId: independent.id, mode: 'subtree' })
  await board.deleteNode(disjoint)
  assert.equal(board.snapshot().deletions[0].token, preview.token)
  const result = await board.deleteNode(preview)
  assert.equal(result.deletedCard, true)
  assert.deepEqual(result.promotedCardIds.sort(), ['first','second','third'])
  assert.deepEqual(board.snapshot().deletions, [])
  assert.equal((await board.deleteNode(preview)).alreadyDeleted, true)
  assert.equal(data.table('cards').get(card.id), undefined)
  assert.equal(data.table('cards').get('second').status, 'active')
  const archivedRoot = threads.get('second')
  assert.ok(archivedRoot.archivedAt && archivedRoot.kind === 'root' && archivedRoot.sessionId === null)
  await board.createNode({ id: 'second', nodeId: 'below-active-child', parentThreadId: 'second-descendant', title: 'New child' })
  const restoredRoot = await board.setThreadArchived('second', archivedRoot.rev, false)
  const scratch = await mkdtemp(join(tmpdir(), 'cardbench-promoted-root-'))
  try {
    data.table('cards').update('second', row => ({ ...row, projectPath: scratch }))
    data.services.workspaceController = { create: () => ({ created: false, workspace: { workspaceId: 'w' } }) }
    data.services.sessionController = { create: ({ sessionId }) => ({ sessionId }), prompt() {}, rename() {} }
    data.services.sessions = { get: id => ({ id }), flush: () => true }
    const started = await board.discuss({ cardId: 'second', nodeId: 'second', message: 'first discussion' })
    assert.equal(started.thread.id, 'second')
    assert.equal(started.thread.kind, 'root')
    assert.equal(started.thread.rev, restoredRoot.rev + 1)
    assert.ok(started.thread.sessionId)
  } finally {
    assert.equal(dirname(resolve(scratch)), resolve(tmpdir()))
    await rm(scratch, { recursive: true, force: true })
    data.services.sessions = { get() {} }
  }
  const first = board.getCard('first')
  assert.equal(first.card.groupId, 'reference')
  assert.equal(first.card.body, '')
  assert.equal(first.card.projectOwnerId, card.id)
  assert.equal(threads.get('first').kind, 'root')
  assert.equal(threads.get('first').sessionId, 'shared')
  assert.equal(threads.get('grandchild').cardId, 'first')
  assert.equal(threads.get('leaf').parentThreadId, 'grandchild')
  const snapshot = board.snapshot()
  assert.equal(snapshot.positions.length, 0)
  assert.equal(snapshot.edges.length, 3)
  assert.ok(snapshot.edges.every(edge => edge.a.cardId !== card.id && edge.b.cardId !== card.id))
  assert.ok([touch, keep, keepInternal, tombstone].every(old => !data.table('edges').get(old.edge.id)))
  assert.ok(snapshot.edges.some(edge => edge.deleted && edge.rev === 3))

  const single = await board.planNodeDeletion({ cardId: 'first', nodeId: 'grandchild', mode: 'node' })
  await board.deleteNode(single)
  assert.equal(threads.get('leaf').parentThreadId, 'first')
  await assert.rejects(board.createNode({ id: external.id, nodeId: 'GRANDCHILD', title: 'late retry' }), { code: 'invalid_payload' })
  const cascade = await board.planNodeDeletion({ cardId: 'first', nodeId: 'first', mode: 'subtree' })
  assert.deepEqual([cascade.nodeCount, cascade.sharedSessionCount, cascade.sessionCount], [2,1,0])
  await board.deleteNode(cascade)
  assert.equal(threads.get('other').sessionId, 'shared')
  assert.deepEqual(board.snapshot().edges, [])
  await assert.rejects(board.discuss({ cardId: external.id, operationId: 'first-op', message: 'old request' }), { code: 'invalid_payload' })
  assert.ok(data.table('retired').entries().every(([key, value]) => /^[0-9a-f]{64}$/.test(key) && Object.keys(value).join() === 'token'))

  const bound = await board.createNode({ id: external.id, nodeId: 'busy-test', title: 'Native' })
  threads.update(bound.id, row => ({ ...row, sessionId: 'gone-on-disk' }))
  const native = await board.planNodeDeletion({ cardId: external.id, nodeId: bound.id, mode: 'subtree' })
  assert.deepEqual([native.sessionCount, native.missingSessionCount], [0, 1])
  data.state.busy = true
  await assert.rejects(board.deleteNode(native), { code: 'node_delete_session_busy' })
  assert.deepEqual(board.snapshot().deletions, [])
  assert.ok(threads.get(bound.id))
  data.state.busy = false
  data.state.fail = 'threads'
  await assert.rejects(board.deleteNode(native), { code: 'node_delete_pending' })
  assert.equal(data.table('deletions').get(external.id).phase, 'local')
  data.state.stat = () => assert.fail('local cleanup must not reopen an already erased native identity')
  await data.open().deleteNode(native)
  assert.equal(threads.get(bound.id), undefined)

  const late = await board.createNode({ id: external.id, nodeId: 'version-test', title: 'Versioned session' })
  threads.update(late.id, row => ({ ...row, sessionId: 'versioned' }))
  let revision = 'r1', createdAt = 1, checks = 0, present = true, cwd = projectPathFor(external.id)
  data.state.stat = id => present ? { header: { id, cwd, createdAt }, revision,
    location: { kind: 'jsonl', path: join(tmpdir(), 'cardbench-delete-fixture', id, 'session.jsonl') } } : undefined
  data.state.activity = () => { if (++checks === 2) revision = 'r2' }
  const changed = await board.planNodeDeletion({ cardId: external.id, nodeId: late.id, mode: 'node' })
  await assert.rejects(board.deleteNode(changed), e => e.code === 'stale_revision' && e.details.reason === 'node_delete_session_changed')
  assert.ok(threads.get(late.id))
  assert.deepEqual(board.snapshot().deletions, [])
  const next = await board.planNodeDeletion(changed)
  assert.notEqual(next.token, changed.token)
  await assert.rejects(board.deleteNode(changed), { code: 'stale_revision' })
  checks = 0
  data.state.activity = () => { if (++checks === 2) createdAt = 2 }
  const needsReview = e => e.code === 'stale_revision' && e.details.reason === 'node_delete_session_changed'
  await assert.rejects(board.deleteNode(next), needsReview)
  assert.deepEqual(board.snapshot().deletions, [])
  const replacement = await board.planNodeDeletion(next)
  assert.notEqual(next.token, replacement.token)
  await assert.rejects(board.deleteNode(next), { code: 'stale_revision' })
  assert.ok(threads.get(late.id))

  present = false
  const missing = await board.planNodeDeletion(next)
  assert.deepEqual([missing.sessionCount, missing.missingSessionCount], [0, 1])
  checks = 0
  data.state.activity = () => { if (++checks === 2) present = true }
  await assert.rejects(board.deleteNode(missing), needsReview)
  assert.deepEqual(board.snapshot().deletions, [])
  await assert.rejects(board.deleteNode(missing), { code: 'stale_revision' })
  assert.equal((await board.planNodeDeletion(missing)).token, replacement.token)

  checks = 0
  data.state.activity = () => { if (++checks === 2) cwd = join(tmpdir(), 'another-project') }
  await assert.rejects(board.deleteNode(replacement), needsReview)
  assert.deepEqual(board.snapshot().deletions, [])
  await assert.rejects(board.planNodeDeletion(replacement), { code: 'node_delete_session_unavailable' })
  await assert.rejects(board.deleteNode(replacement), { code: 'node_delete_session_unavailable' })
  const unlocked = await board.updateCard(external.id, board.getCard(external.id).card.rev, { title: 'Still editable' })
  assert.equal(unlocked.title, 'Still editable')
  assert.ok(threads.get(late.id))

  const separate = fixture(), secondBoard = separate.open()
  const archived = await secondBoard.createCard({ title: 'Archived collection' }, 'human')
  const individually = await secondBoard.createNode({ id: archived.id, nodeId: 'independent-root', title: 'Archived independently' })
  separate.table('threads').update(individually.id, row => ({ ...row, sessionId: 'held-independently',
    archivedAt: archived.createdAt, nativeArchivedAt: archived.createdAt, rev: row.rev + 1 }))
  separate.table('cards').update(archived.id, row => ({ ...row, status: 'archived', rev: row.rev + 1 }))
  const split = await secondBoard.planNodeDeletion({ cardId: archived.id, nodeId: archived.id, mode: 'node' })
  await secondBoard.deleteNode(split)
  const promoted = secondBoard.getCard(individually.id).card
  assert.equal(promoted.status, 'archived')
  assert.ok(!promoted.archiveOwnedSessionIds?.includes('held-independently'))
  await secondBoard.changeCardStatus(promoted.id, promoted.rev, 'restore')
  const held = secondBoard.getCard(promoted.id)
  assert.equal(held.card.status, 'active')
  assert.equal(held.threads[0].archivedAt, archived.createdAt)
  assert.equal(held.threads[0].nativeArchivedAt, archived.createdAt)
}
