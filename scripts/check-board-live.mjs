import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createBoard } from '../src/host/board.js'
import { registerRoutes } from '../src/host/routes.js'
import { createBoardController } from '../src/client/controller.js'
import { watchBoard } from '../src/client/board-refresh.js'

const bus = new EventEmitter()
const tables = new Map()
const domain = { table(name) {
  if (!tables.has(name)) tables.set(name, new Map())
  const rows = tables.get(name)
  function put(key, row) {
    rows.set(key, row)
    bus.emit('domain/changed', { domain: 'cardbench', table: name, key, operation: 'put', value: row })
    return row
  }
  return { entries: () => rows.entries(), get: key => rows.get(key), put,
    update: (key, edit) => put(key, edit(rows.get(key))) }
} }
const routes = new Map()
const ctx = { on: (event, callback) => bus.on(event, callback), effect: setup => setup(),
  connection: { fetch: { register: route => routes.set(route.path, route.fetch) } } }
const board = createBoard(ctx, domain)
registerRoutes(ctx, run => run(board))

async function until(predicate, reason) {
  const deadline = Date.now() + 2500
  while (!predicate() && Date.now() < deadline) await delay(5)
  assert.ok(predicate(), reason)
}

const beforeFetch = globalThis.fetch
const waiting = new Set()
const panels = []
try {
  globalThis.fetch = async (path, init) => {
    const request = new Request(new URL(path, 'http://board.test'), init)
    const url = new URL(request.url)
    if (request.headers.has('prefer') && url.searchParams.has('since')) waiting.add(request)
    try { return await routes.get(url.pathname)(request) }
    finally { waiting.delete(request) }
  }
  const a = await board.createCard({title:'First'}, 'human')
  const b = await board.createCard({title:'Second'}, 'human')
  await board.createNode({id:b.id, nodeId:'keep', title:'Unchanged'})
  for (let i = 0; i < 2; i++) {
    const ui = createBoardController(null, key => key, {})
    const page = new EventTarget()
    const stop = watchBoard(ui.load, { page, host:new EventTarget(), interval:60000 })
    panels.push({ ui, page, stop })
  }
  await until(() => waiting.size === 2, 'both panels should be listening after their first snapshot')
  const [writer, reader] = panels.map(panel => panel.ui)
  const idleTree = reader.getBoardTree(reader.findCard(b.id))
  const idleSessions = reader.getThreadsFor(b.id)
  reader.set({ composer:'private draft' })
  await writer.createIdeaNode(a.id, a.id, 'Observation', 'observation')
  const aChild = {cardId:a.id, nodeId:'observation'}, bRoot = {cardId:b.id, nodeId:b.id}
  await writer.moveCard(a.id, 110, 130, 0)
  const {edge} = await board.addEdge({a:aChild, b:bRoot, directed:true, ifRev:0})
  const block = { id:'sample', type:'text', version:1, data:'from a producer' }
  await board.insertBlock({id:a.id, block})
  await until(() => reader.getBoardTree(reader.findCard(a.id)).nodes.has(aChild.nodeId)
    && reader.findCard(a.id).blocks?.[0].id === block.id
    && reader.getSnapshot().positions.some(row => row.id === a.id && row.x === 110 && row.y === 130)
    && reader.getSnapshot().edges.some(row => row.id === edge.id && !row.deleted),
  'a passive visible reader must receive nodes, positions, edges and producer writes without focus or polling')
  assert.equal(reader.getSnapshot().composer, 'private draft')
  assert.equal(reader.getBoardTree(reader.findCard(b.id)), idleTree)
  assert.equal(reader.getThreadsFor(b.id), idleSessions)
  await until(() => waiting.size === 2, 'rearm both waits')
  panels[1].page.visibilityState = 'hidden'
  panels[1].page.dispatchEvent(new Event('visibilitychange'))
  await until(() => waiting.size === 1, 'hidden panels release the waiting Host request')
  await board.removeEdge({a:aChild, b:bRoot, directed:true, ifRev:edge.rev})
  await until(() => writer.getSnapshot().edges.some(row => row.id === edge.id && row.deleted), 'writer receives removal')
  assert.equal(reader.getSnapshot().edges.find(row => row.id === edge.id).deleted, false)
  panels[1].page.visibilityState = 'visible'
  panels[1].page.dispatchEvent(new Event('visibilitychange'))
  await until(() => reader.getSnapshot().edges.some(row => row.id === edge.id && row.deleted),
    'resuming from an old cursor must immediately catch up')
  console.log('OK: passive panels follow Host writes, preserve unrelated card models and drafts, and catch up after hiding')
} finally {
  for (const {stop, ui} of panels) { stop(); ui.disposeOperations() }
  globalThis.fetch = beforeFetch
  await until(() => waiting.size === 0, 'unmount releases every waiting Host request')
}
