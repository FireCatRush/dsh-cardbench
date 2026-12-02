import assert from 'node:assert/strict'
import { createBoardController } from '../src/client/controller.js'
import { createBoard } from '../src/host/board.js'
import { domainSpec, newCard } from '../src/host/records.js'
import { registerRoutes } from '../src/host/routes.js'
import { ROUTES } from '../src/shared/protocol.js'

class Table extends Map {
  constructor(spec) { super(); this.schema = spec.valueSchema }
  put(id, row) { this.set(id, structuredClone(this.schema.parse(row))) }
  update(id, fn) { const next = fn(this.get(id)); this.put(id, next); return next }
  deleteMany(ids) { for (const id of ids) this.delete(id) }
}
const tables = Object.fromEntries(Object.entries(domainSpec.tables).map(([name,spec]) => [name,new Table(spec)]))
const domain = { table:name => tables[name] }
const open = () => createBoard({}, domain)
let board = open()
const old = { title:'Legacy create' }
assert.notEqual((await board.createCard(old,'agent')).id, (await board.createCard(old,'agent')).id)
const request = { title:'An intent', requestId:'1'.repeat(32) }
const [a,b] = await Promise.all([board.createCard(request,'human'),board.createCard(request,'human')])
assert.deepEqual(a,b)
await assert.rejects(board.createCard({...request,body:'Changed request'},'human'), {code:'card_create_conflict'})
await assert.rejects(board.createCard({...request,requestId:'invalid'},'human'), {code:'invalid_payload'})
const plan = await board.planNodeDeletion({cardId:a.id,nodeId:a.id,mode:'subtree'})
await board.deleteNode(plan)
board = open()
await assert.rejects(board.createCard(request,'human'), {code:'card_create_retired',status:409})
assert.equal(tables.cards.get(a.id), undefined)

const parent = await board.createCard({title:'Existing owner'},'human')
const collision = { title:'Case collision',requestId:'2'.repeat(32) }
const id = newCard(collision,'human').id.toUpperCase()
await board.createNode({id:parent.id,nodeId:id,title:'Existing node'})
await assert.rejects(board.createCard(collision,'human'), {code:'invalid_payload'})
const race = {title:'Contested ID',requestId:'3'.repeat(32)}
const competingId = newCard(race,'human').id.toUpperCase()
const writers = await Promise.allSettled([board.createCard(race,'human'),board.createNode({id:parent.id,nodeId:competingId,title:'Node'})])
assert.equal(writers.filter(result => result.status === 'fulfilled').length, 1)

const group = await board.createGroup({name:'Original group'})
const routes = new Map(), attempts = [], previousFetch = globalThis.fetch
registerRoutes({effect:fn => fn(),connection:{fetch:{register(route) {routes.set(route.path,route.fetch)}}}}, fn => fn(board))
try {
  let loseReply = true
  globalThis.fetch = async (path, options) => {
    const result = await routes.get(path)(new Request('http://fixture.test' + path, options))
    if (path === ROUTES.dispatch) {
      attempts.push(JSON.parse(options.body).payload)
      if (loseReply) { loseReply = false; throw Error('Lost response after durable card creation') }
    }
    return result
  }
  const ui = createBoardController(null, key => key, {})
  await ui.load()
  const draft = 'Field note\nContents'
  ui.set({composer:draft,composerKind:group.id})
  await ui.createNote()
  assert.equal(ui.getSnapshot().composer, draft)
  const first = board.snapshot().cards.find(card => card.title === 'Field note')
  const renamed = await board.updateCard(first.id, first.rev, {title:'Renamed elsewhere'})
  await board.changeCardStatus(first.id, renamed.rev, 'archive')
  const renamedGroup = await board.renameGroup({id:group.id,ifRev:group.rev,name:'Renamed group'})
  await board.deleteGroup({id:group.id,ifRev:renamedGroup.rev})
  board = open()
  await ui.load()
  assert.equal(ui.getSnapshot().composerKind, null)
  const count = tables.cards.size
  await ui.createNote()
  assert.deepEqual(attempts[1], attempts[0])
  assert.equal(tables.cards.size, count)
  assert.equal(ui.getSnapshot().composer, '')
  assert.equal(ui.findCard(first.id).title, 'Renamed elsewhere')
  assert.equal(ui.findCard(first.id).status, 'archived')
  ui.set({composer:draft})
  await ui.createNote()
  assert.notEqual(attempts[2].requestId, attempts[1].requestId)
  assert.equal(tables.cards.size, count + 1)
  loseReply = true
  const retiredDraft = 'Repost this'
  ui.set({composer:retiredDraft})
  await ui.createNote()
  const erased = board.snapshot().cards.find(card => card.title === retiredDraft)
  await board.deleteNode(await board.planNodeDeletion({cardId:erased.id,nodeId:erased.id,mode:'subtree'}))
  await ui.load()
  await ui.createNote()
  assert.equal(ui.getSnapshot().error, 'composerAlreadyDeleted')
  assert.equal(tables.cards.size, count + 1)
  await ui.load()
  await ui.createNote()
  assert.equal(attempts[3].requestId, attempts[5].requestId)
  assert.equal(ui.getSnapshot().composer, retiredDraft)
  ui.set({composer:''})
  ui.set({composer:retiredDraft})
  await ui.createNote()
  assert.notEqual(attempts[5].requestId, attempts[6].requestId)
  assert.equal(ui.getSnapshot().composer, '')
  assert.notEqual(board.snapshot().cards.find(card => card.title === retiredDraft).id, erased.id)
} finally { globalThis.fetch = previousFetch }
console.log('OK: concurrent and lost create receipts, archived/group-deleted retries, hard-delete tombstones and case-insensitive IDs')
