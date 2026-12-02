import assert from 'node:assert/strict'
import { createBoard } from '../src/host/board.js'
import { domainSpec, newCard } from '../src/host/records.js'
import { registerRoutes } from '../src/host/routes.js'
import { pendingThreadAction } from '../src/shared/thread-status.js'

// Save JSON between board instances; inject one failed table write at a specific durable boundary.
function fixture() {
  const tables = new Map(), archived = new Set(), listeners = new Map(), changes = []
  let failWrite
  function table(name) {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const get = id => data.has(id) ? JSON.parse(data.get(id)) : undefined
    function put(id, row) {
      domainSpec.tables[name].valueSchema.parse(row)
      if (name === 'threads' && failWrite?.(get(id), row)) {
        failWrite = undefined
        throw new Error('simulated write failure')
      }
      data.set(id, JSON.stringify(row))
      return row
    }
    return { get, put, entries:() => [...data.keys()].map(id => [id, get(id)]),
      update:(id, transform) => put(id, transform(get(id))) }
  }
  const native = {
    archiveSession({ sessionId }) {
      if (archived.has(sessionId)) return
      archived.add(sessionId)
      changes.push('archive')
      for (const listener of listeners.get('workspace/session-archived') ?? []) listener({ sessionId })
    },
    async unarchiveSession({ sessionId }) {
      if (!archived.has(sessionId)) return
      // DSH awaits every unarchiving hook before it removes the native archive marker.
      await Promise.all([...(listeners.get('workspace/session-unarchiving') ?? [])].map(listener => listener({ sessionId })))
      archived.delete(sessionId)
      changes.push('restore')
    },
  }
  const services = { workspaceRegistry:{ get archivedSessionIds() { return [...archived] } }, workspaceController:native }
  const ctx = { get:name => services[name], on(event, listener) {
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event).add(listener)
    return () => listeners.get(event).delete(listener)
  } }
  let board
  const card = newCard({title:'card'}, 'human')
  table('cards').put(card.id, card)
  const id = 'node', session = 'original'
  const threads = table('threads')
  threads.put(id, { id, cardId:card.id, parentThreadId:card.id, kind:'idea', sessionId:session,
    title:'node', createdAt:card.createdAt, archivedAt:null, nativeArchivedAt:null, rev:1 })
  function reopen() { board = createBoard(ctx, { table }) }
  reopen()
  return {
    id, session, card, archived, changes, table, reopen, get board() { return board },
    row:() => threads.get(id),
    change:(action, rev = threads.get(id).rev) => board.setThreadArchived(id, rev, action === 'archive'),
    stopAt:condition => { failWrite = condition },
  }
}

const finalWrite = (old, next) => old.pendingAction && !next.pendingAction
async function interrupt(f, action, when = finalWrite) {
  f.stopAt(when)
  await assert.rejects(f.change(action), error =>
    error.code === 'session_sync_failed' && error.details.thread.rev === f.row().rev &&
    error.details.failedThreads[0].message === 'simulated write failure')
  f.reopen()
}
function checkSettled(f, action, native = action === 'archive') {
  assert.equal(pendingThreadAction(f.row()), null)
  assert.equal(Object.hasOwn(f.row(), 'pendingAction'), false)
  assert.equal(Boolean(f.row().archivedAt), action === 'archive')
  assert.equal(f.archived.has(f.session), native)
}

for (const action of ['archive','restore']) {
  const opposite = action === 'archive' ? 'restore' : 'archive'
  for (const command of [action,opposite]) {
    const f = fixture()
    if (action === 'restore') await f.change('archive')
    const staleRev = f.row().rev
    await interrupt(f, action)
    assert.equal(f.row().pendingAction, action)
    assert.equal(f.archived.has(f.session), action === 'archive')
    assert.equal(Boolean(f.row().nativeArchivedAt), action === 'archive')
    assert.equal(Boolean(f.row().archivedAt), action !== 'archive')
    const before = [...f.changes]
    await assert.rejects(f.change(opposite, staleRev), e => e.code === 'stale_revision' && e.details.thread.rev === f.row().rev)
    await assert.rejects(f.board.renameThread(f.id, f.row().rev, 'too soon'), {code:'invalid_payload'})
    await assert.rejects(f.board.createNode({id:f.card.id, nodeId:'another', title:'child', parentThreadId:f.id}), {code:'invalid_payload'})
    await assert.rejects(f.board.addEdge({a:{cardId:f.card.id,nodeId:f.id}, b:{cardId:f.card.id,nodeId:f.card.id}, ifRev:0}), {code:'invalid_payload'})
    await f.change(command)
    checkSettled(f, command)
    assert.deepEqual(f.changes, command === action ? before : [...before,command])
  }
}

// Without a durable receipt the archive could belong to another surface. Resolving the node
// must preserve that archive until the user explicitly restores the native session.
{
  const f = fixture()
  await interrupt(f, 'archive', (old,next) => !old.pendingAction && next.pendingAction)
  assert.equal(f.row().pendingAction, undefined)
  assert.deepEqual(f.changes, [])
  await interrupt(f, 'archive', (old,next) => !old.nativeArchivedAt && next.nativeArchivedAt)
  assert.equal(f.row().pendingAction, 'archive')
  assert.ok(f.archived.has(f.session))
  await f.change('restore')
  checkSettled(f, 'restore', true)
  await f.board.restoreNativeSession(f.id, f.row().rev)
  assert.deepEqual(f.changes, ['archive','restore'])
  await f.change('archive')
  await interrupt(f, 'restore', (old,next) => old.nativeArchivedAt && !next.nativeArchivedAt)
  assert.ok(f.archived.has(f.session), 'a failed ownership release prevents the native restore from committing')
  assert.ok(f.row().nativeArchivedAt)
  await f.change('restore')
  checkSettled(f, 'restore')
}

// An old panel offers the native-only restore action on this legacy half-archived node.
{
  const f = fixture(), row = f.row()
  f.table('threads').put(f.id, {...row, nativeArchivedAt:f.card.createdAt})
  f.archived.add(f.session)
  f.reopen()
  assert.equal(pendingThreadAction(f.row()), 'archive')
  const restored = await f.board.restoreNativeSession(f.id, row.rev)
  assert.deepEqual(restored, f.row())
  checkSettled(f, 'restore')
}

for (const pending of ['archive','restore']) {
  const f = fixture()
  if (pending === 'restore') await f.change('archive')
  await interrupt(f, pending)
  const result = await f.board.changeCardStatus(f.card.id, f.card.rev, 'archive')
  assert.equal(result.ok, true)
  assert.equal(Boolean(f.row().archivedAt), pending === 'archive')
  assert.equal(f.row().pendingAction, undefined)
  assert.equal(Boolean(result.card.archiveOwnedSessionIds?.includes(f.session)), pending === 'restore')
  f.reopen()
  const restored = await f.board.changeCardStatus(f.card.id, result.card.rev, 'restore')
  assert.equal(restored.ok, true)
  checkSettled(f, pending)
}

// Old stored cards may already be archived while a node operation is unfinished.
// The restore must see it even if this card itself owns no native sessions.
for (const pending of ['archive','restore']) {
  const f = fixture()
  if (pending === 'restore') await f.change('archive')
  await interrupt(f, pending)
  f.table('cards').put(f.card.id, {...f.card, status:'archived'})
  f.reopen()
  const restored = await f.board.changeCardStatus(f.card.id, f.card.rev, 'restore')
  assert.equal(restored.ok, true)
  checkSettled(f, pending)
}

// Check the older client's native-only command and its JSON response when the native archive
// succeeded but its ownership receipt was never stored. Only this explicit command restores it.
{
  const f = fixture()
  await interrupt(f, 'archive', (old,next) => !old.nativeArchivedAt && next.nativeArchivedAt)
  const routes = new Map()
  registerRoutes({ effect:setup => setup(), connection:{fetch:{register:route => routes.set(route.path, route)}} },
    run => run(f.board))
  async function request(ifRev) {
    const path = '/api/cardbench/dispatch'
    const response = await routes.get(path).fetch(new Request('http://local.test' + path, {
      method:'POST', body:JSON.stringify({verb:'restoreNativeSession', payload:{id:f.id}, ifRev}),
    }))
    return { status:response.status, body:await response.json() }
  }
  const stale = await request(1)
  assert.equal(stale.status, 409)
  assert.deepEqual(stale.body.thread, f.row())
  const response = await request(f.row().rev)
  assert.equal(response.status, 200)
  assert.deepEqual(response.body.thread, f.row())
  checkSettled(f, 'restore')
  assert.deepEqual(f.changes, ['archive','restore'])
}
console.log('OK: node archive/restore interruption, retry, undo, stale windows, legacy state and whole-card ownership')
