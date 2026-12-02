import assert from 'node:assert/strict'
import { createBoard } from '../src/host/board.js'
import { registerRoutes } from '../src/host/routes.js'
import { ROUTES } from '../src/shared/protocol.js'

export async function checkArchiveActivity(domain) {
  const routes = new Map()
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const registry = { archivedSessionIds: ['unrelated-session'] }
  const services = { workspaceRegistry: registry, workspaceController: {
    async archiveSession() {
      entered.resolve()
      await finish.promise
      throw new Error('native session still in use')
    },
  } }
  // No domain change notifications here. ETag changes must follow the live
  // operation even while storage is silent.
  const ctx = {
    get: name => services[name], on: () => () => {}, effect: setup => setup(),
    connection: { fetch: { register(route) { routes.set(route.path, route.fetch) } } },
  }
  let board = createBoard(ctx, domain)
  registerRoutes(ctx, run => run(board))
  const read = (etag, query = '') => routes.get(ROUTES.cards)(new Request('http://localhost' + ROUTES.cards + query,
    { headers: etag ? { 'if-none-match': etag } : {} }))
  const write = (verb, payload, ifRev) => routes.get(ROUTES.dispatch)(new Request('http://localhost' + ROUTES.dispatch, {
    method: 'POST', body: JSON.stringify({ verb, payload, ifRev }),
  }))
  const a = (await (await write('create', { title: 'A' })).json()).card
  const b = (await (await write('create', { title: 'B' })).json()).card
  const node = { id: 'child-a', cardId: a.id, sessionId: 'bound-session', kind: 'discussion',
    title: 'A child', rev: 1, createdAt: a.createdAt }
  domain.table('threads').put(node.id, node)
  const idle = await read()
  const idleTag = idle.headers.get('etag')
  assert.ok(idleTag)
  assert.deepEqual((await idle.json()).archiveOperations, [])
  assert.equal((await read(idleTag)).status, 304)

  const post = write('archive', { id: a.id }, a.rev)
  await entered.promise
  const active = await read(idleTag)
  assert.equal(active.status, 200)
  const activeTag = active.headers.get('etag')
  const snapshot = await active.json()
  assert.deepEqual(snapshot.archiveOperations, [{ verb: 'archive', cardId: a.id }])
  assert.equal(snapshot.cards.find(c => c.id === a.id).pendingAction, 'archive')
  assert.equal((await write('update', { id: b.id, title: 'B renamed' }, b.rev)).status, 200)
  assert.equal((await write('create', { title: 'C' })).status, 200)
  assert.equal((await read(activeTag)).status, 304)
  finish.resolve()
  assert.equal((await post).status, 409)
  const after = await read(activeTag)
  assert.equal(after.status, 200)
  assert.deepEqual((await after.json()).archiveOperations, [])

  board = createBoard(ctx, domain)
  const cold = await (await read()).json()
  assert.deepEqual(cold.archiveOperations, [])
  assert.equal(cold.cards.find(c => c.id === a.id).pendingAction, 'archive')
  const currentTag = (await read()).headers.get('etag')
  const statusOf = async id => {
    const response = await read(currentTag, '?nativeStatusFor=' + encodeURIComponent(id))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('etag'), null)
    return (await response.json()).nativeArchiveStatus
  }
  assert.equal(await statusOf(node.id), null, 'a binding alone does not establish native existence')
  services.sessionPersistence = { stat: async id => ({ header: { id } }) }
  assert.deepEqual(await statusOf(node.id), { nodeId: node.id, sessionId: node.sessionId, archived: false })
  registry.archivedSessionIds.push(node.sessionId)
  assert.deepEqual(await statusOf(node.id), { nodeId: node.id, sessionId: node.sessionId, archived: true })
  assert.equal(await statusOf(b.id), null)
  assert.equal(await statusOf('unrelated-session'), null)
  services.sessionPersistence = { stat: async () => undefined }
  services.sessions = { get: id => ({ id }) }
  assert.deepEqual(await statusOf(node.id), { nodeId: node.id, sessionId: node.sessionId, archived: true })
  delete services.sessions
  services.sessionPersistence.stat = async () => ({ header: { id: 'different' } })
  assert.equal(await statusOf(node.id), null)
  services.sessionPersistence.stat = async () => {
    domain.table('threads').put(node.id, { ...node, sessionId: 'replacement' })
    return { header: { id: node.sessionId } }
  }
  assert.equal(await statusOf(node.id), null, 'a rebind during cold lookup cannot confirm the old target')
  domain.table('threads').put(node.id, node)
  services.sessionPersistence.stat = async id => ({ header: { id } })
  delete services.workspaceRegistry
  assert.equal(await statusOf(node.id), null)
  assert.equal((await read(currentTag, '?nativeStatusFor=bad%2Fid')).status, 400)
  console.log('OK: live archive activity, conditional reads, unrelated writes, cold recovery and bound native archive lookup')
}
