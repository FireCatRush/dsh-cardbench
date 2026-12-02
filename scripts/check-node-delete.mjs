import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { createBoard, openBoard } from '../src/host/board.js'
import { edgeIdentity } from '../src/host/directed-edges.js'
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
      state.beforePut?.(name, id, row)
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
  return { state, table, services, open: () => createBoard(ctx, { table }), reopen: () => openBoard(ctx, { table }) }
}

const v3Hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// V3 sorted the two endpoint tuples, then hashed their serialized strings.
function v3Edge(a, b, rev, deleted = false) {
  const key = end => JSON.stringify([end.cardId, end.nodeId])
  const [first, second] = key(a) < key(b) ? [a,b] : [b,a]
  return { id:v3Hash([key(first),key(second)]), a:first, b:second, rev, deleted }
}

async function checkLegacyDeletionJournal(phase, expanded) {
  const data = fixture()
  const original = data.open()
  const card = await original.createCard({ title:'V3 parent' }, 'human')
  const outside = await original.createCard({ title:'Keep this card' }, 'human')
  const child = await original.createNode({ id:card.id, nodeId:'child', title:'Promote me' })
  const sibling = await original.createNode({ id:outside.id, nodeId:'outside-child', title:'Other node' })
  const rootEnd = { cardId:card.id, nodeId:card.id }
  const oldEnd = { cardId:card.id, nodeId:child.id }, newEnd = { cardId:child.id, nodeId:child.id }
  const external = { cardId:outside.id, nodeId:outside.id }, other = { cardId:outside.id, nodeId:sibling.id }
  const removed = v3Edge(rootEnd, external, 5)
  const kept = v3Edge(oldEnd, external, 7), tombstone = v3Edge(oldEnd, other, 3, true)
  const promoted = v3Edge(newEnd, external, kept.rev + 1)
  const promotedTombstone = v3Edge(newEnd, other, tombstone.rev + 1, true)
  const unaffected = v3Edge(external, other, 9)
  const token = v3Hash(['saved v3 confirmation',card.id])
  const receipt = v3Hash(['receipt',card.id,card.id,'node',token])
  const view = { cardId:card.id, nodeId:card.id, mode:'node', title:card.title, path:[card.title], token,
    nodeCount:1, directChildren:1, edgeCount:1, rewiredEdgeCount:1, sessionCount:0, sharedSessionCount:0, missingSessionCount:0 }
  const job = { view, phase, retired:[v3Hash(['node',card.id.toLowerCase()]),receipt], native:[], sessions:[],
    deletedNodeIds:[card.id], promotedCardIds:[child.id], edgeCards:[card.id,outside.id],
    puts:{ cards:[{ ...card, id:child.id, title:child.title, projectOwnerId:card.id, projectPath:projectPathFor(card.id), rev:child.rev+1 }],
      threads:[], edges:[promoted,promotedTombstone] },
    removes:{ cards:[card.id], threads:[child.id], positions:[], edges:[removed.id,kept.id,tombstone.id] } }
  const jobs = data.table('deletions'), edges = data.table('edges')
  function relations(row) {
    const identities = expanded ? [edgeIdentity(row.a, row.b), edgeIdentity(row.b, row.a)]
      : [edgeIdentity(row.a, row.b, false)]
    return identities.map(identity => ({ ...identity, rev: row.rev, deleted: row.deleted }))
  }
  const approvedKeys = [removed, kept, tombstone].flatMap(row => relations(row).map(edge => edge.id))
  const approvedView = expanded ? { ...view, edgeCount: 2, rewiredEdgeCount: 2 } : view
  // V4 converted deletion journals before touching the first edge on disk.
  jobs.put(card.id, expanded ? { ...job, edgeFormat: 'directed', view: approvedView,
    puts: { ...job.puts, edges: job.puts.edges.flatMap(relations) },
    removes: { ...job.removes, edges: approvedKeys },
  } : job)
  // In the later crash all the old edge keys have already been erased; the only record
  // identifying some keys is the approved list of hashes. The v3 rewrites are on disk.
  const sourceRows = phase === 'native' ? [removed,kept,tombstone] : [promoted,promotedTombstone]
  for (const row of [...sourceRows,unaffected]) edges.put(row.id, row)

  let writes = 0
  data.state.beforePut = name => {
    if (name === 'edges' && ++writes === 2) throw Error('interrupted relation upgrade')
  }
  await assert.rejects(data.reopen(), /interrupted relation upgrade/)
  data.state.beforePut = null
  const migrated = await data.reopen()
  const saved = jobs.get(card.id)
  assert.equal(saved.phase, phase)
  assert.equal(saved.edgeFormat, expanded ? 'directed' : 'mixed')
  assert.deepEqual(saved.view, approvedView)
  assert.deepEqual(saved.retired, job.retired)
  assert.deepEqual([...saved.removes.edges].sort(), [...approvedKeys].sort())
  assert.equal(saved.puts.edges.length, expanded ? 4 : 2)
  data.state.beforePut = () => assert.fail('reopening completed migration must not write')
  await data.reopen()
  data.state.beforePut = null
  const pending = await migrated.planNodeDeletion(view)
  assert.equal(pending.token, token)
  assert.equal(pending.rewiredEdgeCount, approvedView.rewiredEdgeCount)
  data.state.fail = 'threads'
  await assert.rejects(migrated.deleteNode(view), {code:'node_delete_pending'})
  const restarted = await data.reopen()
  await restarted.deleteNode(view)
  assert.equal((await restarted.deleteNode(view)).alreadyDeleted, true)
  assert.equal(edges.entries().length, expanded ? 5 : 3)
  assert.deepEqual(edges.get(unaffected.id), { ...unaffected, directed: false })
  for (const row of [promoted, promotedTombstone]) {
    for (const relation of relations(row)) assert.deepEqual(edges.get(relation.id), relation)
  }
  for (const key of [...approvedKeys, ...job.removes.edges]) assert.equal(edges.get(key), undefined)
  assert.deepEqual(restarted.snapshot().deletions, [])
  const reversed = await restarted.removeEdge({ a: external, b: newEnd, directed: expanded, ifRev: promoted.rev })
  assert.equal(reversed.edge.rev, promoted.rev + 1)
  if (expanded) {
    assert.equal(edges.get(edgeIdentity(newEnd,external).id).rev, promoted.rev)
    assert.equal(edges.get(edgeIdentity(newEnd,external).id).deleted, false)
  } else {
    assert.deepEqual(edges.get(promoted.id), reversed.edge)
  }
}

async function checkDeletionReceipts() {
  const data = fixture()
  let board = data.open()
  const owner = await board.createCard({ title: 'Owner' }, 'human')
  const sibling = await board.createCard({ title: 'Independent owner' }, 'human')
  const operationId = 'import-001'
  const threads = data.table('threads')
  for (const [card, id] of [[owner, 'old-node'], [sibling, 'surviving-node']]) {
    await board.createNode({ id: card.id, nodeId: id, title: id })
    threads.update(id, row => ({ ...row, sessionId: 'session-' + id, operationId }))
  }
  const retrySibling = () => board.discuss({ cardId: sibling.id, nodeId: 'surviving-node', operationId, message: 'retry' })
  const first = await board.planNodeDeletion({ cardId: owner.id, nodeId: 'old-node', mode: 'subtree' })
  await board.deleteNode(first)
  board = await data.reopen()
  assert.equal((await retrySibling()).sessionId, 'session-surviving-node')
  await assert.rejects(board.discuss({ cardId: owner.id, operationId, message: 'late retry' }), { code: 'invalid_payload' })
  const independent = await board.createCard({ title: 'New independent operation' }, 'human')
  const project = await mkdtemp(join(tmpdir(), 'cardbench-operation-scope-'))
  try {
    data.table('cards').update(independent.id, row => ({ ...row, projectPath: project }))
    data.services.workspaceController = { create: () => ({ created: false, workspace: { workspaceId: 'w' } }) }
    data.services.sessionController = { create: ({ sessionId }) => ({ sessionId }), prompt() {} }
    data.services.sessions = { get: id => ({ id }), flush: () => true }
    const result = await board.discuss({ cardId: independent.id, operationId, message: 'Start here for the first time' })
    assert.ok(result.sessionId)
    assert.equal(result.thread.operationId, operationId)
  } finally {
    assert.equal(dirname(resolve(project)), resolve(tmpdir()))
    await rm(project, { recursive: true, force: true })
  }

  const second = await board.createNode({ id: owner.id, nodeId: 'later-node', title: 'Another deletion' })
  const later = await board.planNodeDeletion({ cardId: owner.id, nodeId: second.id, mode: 'node' })
  data.state.fail = 'threads'
  await assert.rejects(board.deleteNode(later), { code: 'node_delete_pending' })
  board = await data.reopen()
  assert.equal((await board.deleteNode(first)).alreadyDeleted, true)
  assert.equal(board.snapshot().deletions[0].token, later.token)
  assert.ok(threads.get(second.id))
  await board.deleteNode(later)
  assert.equal(threads.get(second.id), undefined)

  // V3 and early v4 store only the digest of an operation ID. An existing
  // binding or intent on another card has enough provenance to keep working.
  data.table('retired').put(v3Hash(['discussion', operationId]), { token: first.token })
  const pending = await board.createCard({ title: 'Interrupted independent start' }, 'human')
  data.table('cards').update(pending.id, row => ({ ...row, pendingDiscussion: {
    operationId, nodeId: 'recover-me', kind: 'discussion', phase: 'allocating', mode: 'fork',
    parentSessionId: 'parent-session', workspaceId: 'workspace', title: 'Recover', prompt: 'Saved prompt',
    requestId: 'cardbench-00000000-0000-4000-a000-000000000001',
  } }))
  const unbound = await board.createCard({ title: 'No matching intent' }, 'human')
  board = await data.reopen()
  assert.equal((await retrySibling()).sessionId, 'session-surviving-node')
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await board.discuss({ cardId: pending.id, operationId, recovery: 'dismiss' })
    assert.equal(result.card.pendingDiscussion, undefined)
  }
  await assert.rejects(board.discuss({ cardId: unbound.id, operationId, message: 'orphaned retry' }), { code: 'invalid_payload' })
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
  const incoming = await board.addEdge({ a: outside, b: ep(card.id) })
  const keep = await board.addEdge({ a: ep('leaf'), b: outside })
  const keepInternal = await board.addEdge({ a: ep('first'), b: ep('second'), directed: false })
  const tombstone = await board.addEdge({ a: ep('first'), b: outside })
  await board.removeEdge({ a: ep('first'), b: outside, ifRev: tombstone.edge.rev })
  await board.addEdge({ a: outside, b: ep('first') })
  await board.setThreadArchived('second', threads.get('second').rev, true)
  await board.moveCard({ id: card.id, x: 4, y: 6, ifRev: 0 })
  const params = { cardId: card.id, nodeId: card.id, mode: 'node' }
  const stale = await board.planNodeDeletion(params)
  await add('third')
  await assert.rejects(board.deleteNode(stale), { code: 'stale_revision' })
  const oneWay = await board.planNodeDeletion(params)
  const reverse = await board.addEdge({ a: outside, b: ep('leaf') })
  await assert.rejects(board.deleteNode(oneWay), { code: 'stale_revision' })
  const preview = await board.planNodeDeletion(params)
  assert.deepEqual([preview.nodeCount, preview.directChildren, preview.edgeCount, preview.rewiredEdgeCount], [1,3,2,4])
  data.state.fail = 'threads'
  await assert.rejects(board.deleteNode(preview), e => e.code === 'node_delete_pending' && e.details.plan.token === preview.token)
  assert.equal(data.table('deletions').get(card.id).edgeFormat, 'mixed')
  board = await data.reopen()
  assert.equal(board.snapshot().deletions[0].token, preview.token)
  assert.equal(board.snapshot().deletions[0].rewiredEdgeCount, 4)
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
  assert.equal(snapshot.edges.length, 5)
  assert.ok(snapshot.edges.every(edge => edge.a.cardId !== card.id && edge.b.cardId !== card.id))
  assert.ok([touch, incoming, keep, reverse, keepInternal, tombstone].every(old => !data.table('edges').get(old.edge.id)))
  const movedLeaf = { cardId: 'first', nodeId: 'leaf' }, movedFirst = { cardId:'first', nodeId:'first' }
  const movedSecond = { cardId: 'second', nodeId: 'second' }
  const promotedPair = edgeIdentity(movedSecond, movedFirst, false)
  assert.deepEqual(data.table('edges').get(promotedPair.id), {
    ...promotedPair, rev: keepInternal.edge.rev + 1, deleted: false,
  })
  await assert.rejects(board.addEdge({ a: movedSecond, b: movedFirst }), { code: 'edge_type_conflict' })
  const arc = (a,b) => data.table('edges').get(edgeIdentity(a,b).id)
  assert.deepEqual(arc(movedFirst, outside), { ...edgeIdentity(movedFirst, outside), deleted:true, rev:3 })
  assert.deepEqual(arc(outside, movedFirst), { ...edgeIdentity(outside, movedFirst), deleted:false, rev:2 })
  const forward = arc(movedLeaf, outside)
  assert.equal(forward.rev, keep.edge.rev + 1)
  assert.equal(arc(outside, movedLeaf).rev, reverse.edge.rev + 1)
  const hidden = await board.setThreadArchived('leaf', threads.get('leaf').rev, true)
  await assert.rejects(board.removeEdge({a:outside,b:movedLeaf,ifRev:2}), {code:'invalid_payload'})
  await board.setThreadArchived('leaf', hidden.rev, false)
  const disconnected = await board.removeEdge({a:outside, b:movedLeaf, ifRev:2})
  const restored = await board.addEdge({a:outside, b:movedLeaf, ifRev:disconnected.edge.rev})
  assert.equal(restored.edge.rev, 4)
  assert.deepEqual(arc(movedLeaf, outside), forward)

  const single = await board.planNodeDeletion({ cardId: 'first', nodeId: 'grandchild', mode: 'node' })
  await board.deleteNode(single)
  assert.equal(threads.get('leaf').parentThreadId, 'first')
  await assert.rejects(board.createNode({ id: external.id, nodeId: 'GRANDCHILD', title: 'late retry' }), { code: 'invalid_payload' })
  const cascade = await board.planNodeDeletion({ cardId: 'first', nodeId: 'first', mode: 'subtree' })
  assert.deepEqual([cascade.nodeCount, cascade.sharedSessionCount, cascade.sessionCount], [2,1,0])
  await board.deleteNode(cascade)
  assert.equal(threads.get('other').sessionId, 'shared')
  assert.deepEqual(board.snapshot().edges, [])
  await assert.rejects(board.discuss({ cardId: 'first', operationId: 'first-op', message: 'old request' }), { code: 'invalid_payload' })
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
  for (const phase of ['native', 'local']) {
    await checkLegacyDeletionJournal(phase, false)
    await checkLegacyDeletionJournal(phase, true)
  }
  await checkDeletionReceipts()
}
