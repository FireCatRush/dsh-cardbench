import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createBoardController } from '../src/client/controller.js'
import { watchBoard } from '../src/client/board-refresh.js'
import { reconcileRead } from '../src/client/board-read.js'
import { createBoardReplica } from '../src/client/board-replica.js'
import { BOARD_SYNC_HEADERS as H } from '../src/shared/protocol.js'

const a = { id: 'a', title: 'a', rev: 1, status: 'active' }, b = { ...a, id: 'b' }
const aEnd = { cardId: 'a', nodeId: 'a' }, bEnd = { cardId: 'b', nodeId: 'b' }
const edge = { id: 'a'.repeat(64), a: aEnd, b: bEnd, directed: true, rev: 1, deleted: false }
const pos = (rev, x) => ({ id: a.id, rev, x, y: 10, z: rev })
const contents = { cards: [a, b], positions: [], edges: [edge], edgeTypes: ['directed', 'undirected'] }
const snapshot = (cursor, data = contents) => Response.json(data, { headers: { [H.mode]: 'snapshot', [H.cursor]: cursor } })
const delta = (from, cursor, ops) => Response.json({ ops }, { headers: { [H.mode]: 'delta', [H.cursor]: cursor, [H.from]: from } })
const idle = cursor => new Response(null, { status: 204, headers: { [H.mode]: 'idle', [H.cursor]: cursor } })
const previous = globalThis.fetch, requests = []
const panel = createBoardController(null, key => key, {})
globalThis.fetch = (path, options) => {
  const { promise, resolve } = Promise.withResolvers()
  requests.push({ url: new URL(path, 'http://board.test'), options, resolve })
  return promise // Intentionally deliver some responses even after cancellation.
}
async function take(since) {
  await tick()
  const request = requests.shift()
  assert.ok(request, 'expected fetch')
  if (request.options.method !== 'POST') {
    assert.equal(request.options.headers[H.mode], '1')
    assert.equal(request.url.searchParams.get('since'), since ?? null)
  }
  return request
}
const poll = () => panel.load({ background: true, watch: true })
const state = () => panel.getSnapshot()
try {
  const initial = panel.load()
  ;(await take()).resolve(snapshot('c0'))
  await initial
  panel.set({ composer: 'private draft' })
  const untouched = state().cards
  let staleRead = poll(), staleRequest = await take('c0')
  for (const rev of [1, 2]) {
    const move = panel.moveCard(a.id, rev, 10, rev - 1), write = await take()
    assert.equal(JSON.parse(write.options.body).ifRev, rev - 1)
    write.resolve(Response.json({ ok: true, position: pos(rev, rev) }))
    await move
    assert.equal(state().positions[0].rev, rev)
  }
  staleRequest.resolve(snapshot('old', contents))
  await staleRead
  assert.equal(state().positions[0].rev, 2, 'an old full read cannot undo a later receipt')
  const follow = poll()
  ;(await take('c0')).resolve(delta('c0', 'c2', [1, 2].map(n => ({ table: 'positions', put: pos(n,n) }))))
  await follow
  assert.equal(state().cards, untouched)

  staleRead = poll(); staleRequest = await take('c2')
  for (const [verb, rev, deleted] of [['removeEdge',2,true], ['addEdge',3,false]]) {
    const change = panel.changeEdge(verb, aEnd, bEnd), write = await take()
    assert.equal(JSON.parse(write.options.body).ifRev, rev - 1)
    write.resolve(Response.json({ ok: true, changed: true, edge: { ...edge, rev, deleted } }))
    await change
    if (deleted) {
      staleRequest.resolve(snapshot('old'))
      await staleRead
      assert.equal(state().edges[0].deleted, true, 'late snapshot must not clear the confirmed tombstone')
    }
    assert.equal(state().edges[0].rev, rev)
  }
  const reconcile = poll()
  ;(await take('c2')).resolve(delta('c2','c4', [2,3].map(rev => ({table:'edges',put:{...edge, rev, deleted:rev === 2}}))))
  await reconcile
  const oldWrite = panel.moveCard('a', 3, 10, 2), receipt = await take()
  const restore = poll()
  ;(await take('c4')).resolve(snapshot('restarted', { ...contents, cards: [b], edges: [] }))
  await restore
  receipt.resolve(Response.json({ ok:true, position:pos(3,3) }))
  const verify = await take()
  assert.equal(state().positions.length, 0, 'late receipt must not resurrect a physically removed position')
  verify.resolve(snapshot('restarted', { ...contents, cards: [b], edges: [] }))
  await oldWrite

  const manual = panel.load()
  ;(await take()).resolve(snapshot('otherEpoch', { ...contents, positions:[pos(1,-5)] }))
  await manual
  const restoredPosition = state().positions
  const restoredCards = state().cards
  for (const bad of [
    delta('wrong','next',[{table:'positions',put:pos(2,50)}]),
    delta('otherEpoch','next',[{table:'positions',put:pos(2,50)},{table:'cards',remove:a.id}]),
    delta('otherEpoch','next',[{table:'positions',put:{...pos(2,50),x:'50'}}]),
    delta('otherEpoch','next',[{table:'positions',put:{...pos(2,50),internal:'unexpected'}}]),
    idle('wrong'),
  ]) {
    const read = poll()
    ;(await take('otherEpoch')).resolve(bad)
    const reset = await take()
    assert.equal(state().positions, restoredPosition, 'bad packet must not partly apply')
    reset.resolve(snapshot('otherEpoch', { ...contents, positions:[pos(1,-5)] }))
    await read
  }
  assert.equal(state().cards, restoredCards)
  assert.equal(state().composer, 'private draft')
  const removed = panel.changeEdge('removeEdge', aEnd, bEnd)
  const lateRemove = await take()
  const recreated = poll()
  ;(await take('otherEpoch')).resolve(delta('otherEpoch','rebuilt',[
    {table:'edges', put:{...edge, rev:2, deleted:true}},
    {table:'edges', remove:edge.id},
    {table:'edges', put:edge},
  ]))
  await recreated
  lateRemove.resolve(Response.json({ok:true, changed:true, edge:{...edge, rev:2, deleted:true}}))
  const newLifetime = await take()
  assert.equal(state().edges[0].deleted, false, 'a delayed receipt must not remove a recreated edge of identical value')
  newLifetime.resolve(snapshot('rebuilt', {...contents, positions:[pos(1,-5)]}))
  await removed
  const waiting = poll(), pending = await take('rebuilt')
  panel.disposeOperations()
  assert(pending.options.signal.aborted)
  pending.resolve(snapshot('after-dispose'))
  await waiting
  assert.equal(state().positions[0].x, -5)

  // A locally confirmed gesture interrupts a manual refresh. The passive watcher
  // must wait for its replacement full read, including fields absent from deltas.
  const refreshed = createBoardController(null, key => key, {})
  try {
    const starting = refreshed.load()
    ;(await take()).resolve(snapshot('start'))
    await starting
    const move = refreshed.moveCard(a.id, 25, 10, 0), write = await take()
    const manual = refreshed.load(), obsolete = await take()
    const passive = refreshed.load({ background: true, watch: true })
    const verify = refreshed.load({ background: true, force: true })
    write.resolve(Response.json({ ok: true, position: pos(1, 25) }))
    await move
    assert.ok(obsolete.options.signal.aborted)
    obsolete.resolve(snapshot('old'))
    const replacement = await take()
    assert.equal(refreshed.getSnapshot().phase, 'loading')
    assert.equal(requests.length, 0)
    const updated = { ...contents, cards: [{ ...a, title: 'peer edit' }, b], positions: [pos(1, 25)] }
    replacement.resolve(snapshot('new', updated))
    await Promise.all([manual, passive])
    assert.equal(refreshed.getSnapshot().phase, 'ready')
    assert.equal(refreshed.findCard(a.id).title, 'peer edit')
    assert.deepEqual(refreshed.getSnapshot().positions, [pos(1, 25)])
    const forced = await take()
    forced.resolve(snapshot('new', updated))
    await verify
    assert.equal(requests.length, 0)
  } finally { refreshed.disposeOperations() }

  // The first full read crosses the create POST. Its missing row could either
  // precede the commit or follow a deletion, so verify before moving a card.
  for (const outcome of ['active', 'reconnect', 'positioned', 'archived', 'pending', 'deleted', 'disposed']) {
    const canvas = createBoardController(null, key => key, {})
    try {
      const starting = canvas.load()
      ;(await take()).resolve(snapshot('first'))
      await starting
      canvas.changeView('canvas')
      canvas.set({ composer: 'new card' })
      canvas.elements.canvasPlacement = () => ({ x: 12500, y: 400 })
      const creating = canvas.createNote(), receipt = await take()
      const peer = canvas.load({ background: true, watch: true })
      ;(await take('first')).resolve(snapshot('peer', { ...contents, cards: [{ ...a, title: 'peer edit' }, b] }))
      await peer
      const card = { ...a, id: 'new', title: 'new card' }
      receipt.resolve(Response.json({ ok: true, card }))
      let verifying = await take()
      await creating
      assert.equal(canvas.getSnapshot().composer, '')
      canvas.set({ composer: 'new card' })
      let reconnect
      if (outcome === 'reconnect') {
        verifying.resolve(Response.json({}, { status: 503 }))
        await tick()
        assert.equal(requests.length, 0)
        reconnect = canvas.load({ background: true, watch: true })
        verifying = await take()
      }
      const current = { ...card, status: outcome === 'archived' ? 'archived' : 'active',
        ...(outcome === 'pending' ? { pendingAction: 'archive' } : {}) }
      const position = { id: card.id, rev: 1, x: 12500, y: 400, z: 1 }
      const existingPosition = { ...position, x: -90 }
      const positions = outcome === 'positioned' ? [existingPosition] : []
      const cards = outcome === 'deleted' ? [a, b] : [a, b, current]
      if (outcome === 'disposed') {
        canvas.disposeOperations()
        assert.ok(verifying.options.signal.aborted)
      }
      verifying.resolve(snapshot('verified', { ...contents, cards, positions }))
      const shouldPlace = outcome === 'active' || outcome === 'reconnect'
      if (shouldPlace) {
        const placement = await take()
        assert.deepEqual(JSON.parse(placement.options.body), {
          verb: 'moveCard', payload: { id: card.id, x: 12500, y: 400 }, ifRev: 0,
        })
        placement.resolve(Response.json({ ok: true, position }))
      }
      await reconnect
      await tick()
      assert.equal(requests.length, 0, 'no additional move for ' + outcome)
      assert.deepEqual(canvas.getSnapshot().positions, shouldPlace ? [position] : positions)
      assert.equal(canvas.getSnapshot().composer, 'new card', 'verification must preserve the next draft')
    } finally { canvas.disposeOperations() }
  }
} finally { panel.disposeOperations(); globalThis.fetch = previous }

// Native archive verification may finish after a newer position-only read.
let archiveState = { cards: [], positions: [], edges: [] }
let archiveReadOrder
let answer = { mode:'snapshot', cursor:'s0', data:contents }
const archiveReplica = createBoardReplica({ readBoard: async () => answer, state: () => archiveState,
  snapshot(data, _initial, readOrder) { archiveState = data; archiveReadOrder = readOrder; return true },
  publish(patch) { archiveState = { ...archiveState, ...patch } }, errorMessage: () => 'unexpected error',
})
try {
  await archiveReplica.load()
  const nativeRead = archiveReplica.ticket()
  answer = { mode:'delta', cursor:'s1', from:'s0', data:{ops:[{table:'positions', put:pos(1,99)}]} }
  await archiveReplica.load({background:true,watch:true})
  const facts = {nodeId:a.id, sessionId:'session', archived:false}
  assert(archiveReplica.acceptArchive({...contents,nativeArchiveStatus:facts}, nativeRead))
  assert.equal(archiveReadOrder, nativeRead.order, 'a reordered archive response keeps its original request order')
  assert.equal(archiveState.positions[0].x, 99)
  assert.deepEqual(archiveState.nativeArchiveStatus, facts)
  const old = archiveReplica.ticket()
  answer = { mode:'snapshot', cursor:'recovered', data:{...contents, cards:[]} }
  await archiveReplica.load()
  assert.equal(archiveReplica.acceptArchive(contents, old), false)
  assert.deepEqual(archiveState.cards, [])
} finally { archiveReplica.dispose() }

// A legally deep unchanged block retains the card, while an identical revision after restore
// with different block contents must replace it. Host validates nesting from the block root.
let data = { leaf: 1 }
for (let i = 0; i < 63; i++) data = { child: data }
const deep = [{ ...a, blocks:[{ id:'sample',type:'third.party',version:5,data }] }]
assert.equal(reconcileRead(structuredClone(deep), deep, deep), deep)
const modified = structuredClone(deep)
let leaf = modified[0].blocks[0].data
while (leaf.child) leaf = leaf.child
leaf.leaf = 2
assert.deepEqual(reconcileRead(modified, deep, deep), modified)

const page = new EventTarget(), host = new EventTarget(), samples = []
let time = 0
const stop = watchBoard(async options => { samples.push(options); return false }, {
  page, host, interval: 60000, verifyInterval: 100, now: () => time, random: () => 0.5,
})
try {
  await tick()
  assert.equal(samples.at(-1).force, false)
  time = 85
  host.dispatchEvent(new Event('focus')); await tick()
  assert.equal(samples.at(-1).force, false)
  time = 91
  host.dispatchEvent(new Event('focus')); await tick()
  assert.equal(samples.at(-1).force, true)
  page.visibilityState = 'hidden'
  page.dispatchEvent(new Event('visibilitychange'))
  const before = samples.length
  host.dispatchEvent(new Event('online')); await tick()
  assert.equal(samples.length, before)
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  host.dispatchEvent(new Event('focus')); await tick()
  assert.equal(samples.length, before + 1)
  assert.equal(samples.at(-1).force, true)
} finally { stop() }
console.log('OK: cursor bases, gesture and refresh ordering, post placement after reconnection, authoritative reset, deep blocks and visible calibration')
