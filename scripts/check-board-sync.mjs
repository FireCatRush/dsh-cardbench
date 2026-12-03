import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createBoard } from '../src/host/board.js'
import { positionKey } from '../src/host/records.js'
import { registerRoutes } from '../src/host/routes.js'
import { BOARD_SYNC_HEADERS as H, BOARD_SYNC_VERSION, ROUTES } from '../src/shared/protocol.js'

const bus = new EventEmitter()
const tables = new Map()
const domain = { table(name) {
  if (!tables.has(name)) tables.set(name, new Map())
  const rows = tables.get(name)
  function put(key, value) {
    rows.set(key, value)
    bus.emit('domain/changed', { domain: 'cardbench', table: name, key, operation: 'put', value })
    return value
  }
  return {
    put, entries: () => rows.entries(), get: key => rows.get(key),
    get size() { return rows.size },
    update: (key, edit) => put(key, edit(rows.get(key))),
    delete(key) {
      if (!rows.delete(key)) return false
      bus.emit('domain/changed', { domain: 'cardbench', table: name, key, operation: 'deleted' })
      return true
    },
  }
} }
const board = createBoard({}, domain)
function mount(observe = true) {
  const routes = new Map(), cleanup = []
  const ctx = {
    effect(setup) { cleanup.push(setup()) },
    connection: { fetch: { register(route) { routes.set(route.path, route.fetch); return () => routes.delete(route.path) } } },
  }
  if (observe) ctx.on = (name, fn) => { bus.on(name, fn); cleanup.push(() => bus.off(name, fn)) }
  registerRoutes(ctx, operation => operation(board))
  function get(query = '', headers = {}, signal) {
    return routes.get(ROUTES.cards)(new Request('http://test.local' + ROUTES.cards + query, { headers, signal }))
  }
  return {
    get, read: (since, headers, signal) => get(since ? '?since=' + encodeURIComponent(since) : '',
      { [H.mode]: BOARD_SYNC_VERSION, ...headers }, signal),
    close: () => { for (const dispose of cleanup.reverse()) dispose?.() },
  }
}

const ui = mount()
const cardA = await board.createCard({ title: 'A' }, 'human')
const cardB = await board.createCard({ title: 'B' }, 'human')
const arc = { a: { cardId: cardA.id, nodeId: cardA.id }, b: { cardId: cardB.id, nodeId: cardB.id } }
const first = await ui.read()
assert.equal(first.headers.get(H.mode), 'snapshot')
const original = first.headers.get(H.cursor)
const legacy = await ui.get()
assert.deepEqual(await legacy.json(), await first.json())
assert.equal(legacy.headers.get(H.mode), null)
assert.equal((await ui.get('', { 'if-none-match': legacy.headers.get('etag') })).status, 304)
const idle = await ui.read(original)
assert.equal(idle.status, 204)
assert.equal(await idle.text(), '')
assert.equal(idle.headers.get(H.cursor), original)
assert.equal(idle.headers.get(H.from), null)
const waiting = ui.read(original, { prefer: 'wait=8' })
const pos = await board.moveCard({ id: cardA.id, x: 1, y: 2, ifRev: 0 })
const update = await waiting
assert.equal(update.headers.get(H.from), original)
assert.equal(update.headers.get(H.mode), 'delta')
assert.deepEqual(await update.json(), { ops: [{ table: 'positions', put: pos }] })
const start = update.headers.get(H.cursor)
assert.notEqual(start, original)
const { edge } = await board.addEdge({ ...arc, ifRev: 0 })
const removed = await board.removeEdge({ ...arc, ifRev: 1 })
const restored = await board.addEdge({ ...arc, ifRev: 2 })
domain.table('edges').delete(edge.id)
const recreated = await board.addEdge({ ...arc, ifRev: 0 })
const changes = await ui.read(start)
assert.deepEqual((await changes.json()).ops, [
  { table: 'edges', put: edge }, { table: 'edges', put: removed.edge }, { table: 'edges', put: restored.edge },
  { table: 'edges', remove: edge.id }, { table: 'edges', put: recreated.edge },
])
const beforeDeletion = changes.headers.get(H.cursor)
domain.table('positions').delete(positionKey(pos.id))
const deleted = await ui.read(beforeDeletion)
assert.equal(deleted.headers.get(H.mode), 'snapshot')
assert.deepEqual((await deleted.json()).positions, [])
const afterDeletion = deleted.headers.get(H.cursor)
const archiveRead = ui.read(afterDeletion, { prefer: 'wait=8' })
board.archiveActivity.changed()
assert.equal((await archiveRead).headers.get(H.mode), 'snapshot')

// A committed multi-step deletion remains observable until its durable journal is removed.
const job = { view: { cardId: cardA.id }, promotedCardIds: [], privatePlan: 'internal-only' }
domain.table('deletions').put(cardA.id, job)
const during = (await ui.read()).headers.get(H.cursor)
await board.moveCard({ id: cardB.id, x: 4, y: 4, ifRev: 0 })
const midJob = await ui.read(during)
assert.equal(midJob.headers.get(H.mode), 'snapshot')
assert.deepEqual((await midJob.json()).deletions, [{ cardId: cardA.id, pending: true }])
domain.table('deletions').delete(cardA.id)

// Unknown raw fields and internal tables cannot become public delta instructions.
const beforeSecret = (await ui.read()).headers.get(H.cursor)
domain.table('positions').put(positionKey(pos.id), { ...pos, hiddenFutureField: 'unique-secret' })
const safe = await ui.read(beforeSecret)
assert.equal(safe.headers.get(H.mode), 'snapshot')
assert(!JSON.stringify(await safe.json()).includes('unique-secret'))
const beforeRetired = safe.headers.get(H.cursor)
domain.table('retired').put('secret-private-key', { token: 'secret-private-value' })
const retired = await ui.read(beforeRetired)
assert.equal(retired.headers.get(H.mode), 'snapshot')
assert(!(await retired.text()).includes('secret-private'))

// A silent write models an upstream listener failure. A forced full read must still return the database.
const cursor = retired.headers.get(H.cursor)
tables.get('positions').set(positionKey(pos.id), { ...pos, rev: 2, x: 90 })
const forced = await ui.read(null, { 'if-none-match': '"' + cursor + '"', prefer: 'wait=8' })
assert.equal(forced.headers.get(H.mode), 'snapshot')
assert.equal(forced.headers.get(H.cursor), cursor)
assert.equal((await forced.json()).positions.find(row => row.id === pos.id).x, 90)
assert.equal((await ui.read('bogus')).headers.get(H.mode), 'snapshot')
const detail = await ui.get('?nativeStatusFor=unbound&since=' + encodeURIComponent(cursor), { [H.mode]: BOARD_SYNC_VERSION })
assert.equal(detail.headers.get(H.cursor), null)
assert.equal((await detail.json()).nativeArchiveStatus, null)

for (let i = 0; i < 257; i++) domain.table('positions').put(positionKey(pos.id), { ...pos, rev: i + 3 })
const expired = await ui.read(cursor)
assert.equal(expired.headers.get(H.mode), 'snapshot')
const byteStart = expired.headers.get(H.cursor)
// A supported legacy ID can exceed the limit now imposed on newly created IDs.
const longId = 'a'.repeat(5000), longKey = positionKey(longId)
for (let i = 0; i < 17; i++) domain.table('positions').put(longKey, { ...pos, id: longId, rev: i + 1 })
assert.equal((await ui.read(byteStart)).headers.get(H.mode), 'snapshot')

const abort = new AbortController()
const beforeClose = (await ui.read()).headers.get(H.cursor)
const cancelled = ui.read(beforeClose, { prefer: 'wait=8' }, abort.signal)
abort.abort()
assert((await cancelled).status >= 400)
const whileClosing = ui.read(beforeClose, { prefer: 'wait=8' })
ui.close()
assert((await whileClosing).status >= 400)
assert.equal(bus.listenerCount('domain/changed'), 0)
const restart = mount()
const reopened = await restart.read(beforeClose)
assert.equal(reopened.headers.get(H.mode), 'snapshot')
assert.notEqual(reopened.headers.get(H.cursor), beforeClose)
restart.close()
const oldHost = mount(false)
const fallback = await oldHost.read(original)
assert.equal(fallback.headers.get(H.mode), null)
assert.equal((await fallback.json()).cards.length, 2)
oldHost.close()
console.log('OK: negotiated canvas history, recovery snapshots, event privacy, old clients and cancelled waits')
