import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createBoardController } from '../src/client/controller.js'

const card = id => ({ id, title: id, rev: 1, status: 'active', kind: 'idea' })
const a = card('a'), b = card('b'), c = card('c')
const child = { id: 'child', cardId: 'a', title: 'Child', rev: 1, kind: 'idea', sessionId: null }
const sibling = { ...child, id: 'sibling' }
const source = { cards: [a, b, c], threads: [child, sibling] }
const calls = []
const previousFetch = globalThis.fetch
globalThis.fetch = (url, options) => {
  const wait = Promise.withResolvers()
  calls.push({ url, options, fail: () => wait.reject(Error('Disconnected')), reply: (data, status = 200) => wait.resolve(Response.json(data, { status })) })
  return wait.promise
}
async function nextCall() {
  for (let i = 0; !calls.length && i < 20; i++) await tick()
  assert(calls.length, 'expected an HTTP operation')
  return calls.shift()
}
function open(services = {}) {
  const ui = createBoardController(null, key => key, services)
  ui.set({ ...source, supportsEdgeTypes: true })
  return ui
}
try {
  const ui = open()
  const old = ui.getSnapshot().operations
  const write = ui.changeNoteStatus(a, 'archive'), request = await nextCall()
  assert.equal(ui.cardOperation('a').verb, 'archive')
  assert.equal(ui.isCardBusy('b'), false)
  assert.equal(Object.keys(old).length, 0)
  await ui.archiveThread(child)
  await assert.rejects(ui.createIdeaNode('a', 'a', 'Other', 'other'))
  assert.equal(calls.length, 0)
  const ends = [b, c].map(row => ({ cardId: row.id, nodeId: row.id }))
  const edge = ui.changeEdge('addEdge', ...ends), wire = await nextCall()
  assert.equal(ui.cardOperation('b'), ui.cardOperation('c'))
  await ui.changeEdge('addEdge', ends[0], { cardId: 'a', nodeId: 'a' })
  assert.equal(calls.length, 0)
  const group = ui.writeGroup('createGroup', { name: 'Group' }), catalog = await nextCall()
  ui.set({ composer: 'Other note' })
  const note = ui.createNote(), create = await nextCall()
  assert(ui.isGroupBusy() && ui.isComposerBusy())
  catalog.reply({ ok: true, group: { id: 'group', name: 'Group', rev: 1 } })
  create.reply({ ok: true, card: card('new') })
  wire.reply({ ok: true, changed: true, edge: { id: 'edge', a: ends[0], b: ends[1], directed: true, rev: 1 } })
  await Promise.all([group, note, edge])
  assert(!ui.isGroupBusy() && !ui.isComposerBusy() && !ui.isCardBusy('b'))
  request.fail()
  const verify = await nextCall()
  assert.equal(ui.cardOperation('a').phase, 'confirming')
  verify.reply(source)
  await write
  assert.equal(ui.getSnapshot().archiveChecks.a.outcome, 'unchanged')
  await ui.archiveThread(sibling)
  assert.equal(calls.length, 0, 'another target cannot erase the original unresolved action')
  const remote = ui.load(), read = await nextCall()
  read.reply({ ...source, archiveOperations: [{ verb: 'archive', cardId: 'a' }] })
  await remote
  assert(ui.isCardBusy('a'))
  await ui.retryArchive('a')
  assert.equal(calls.length, 0)
  const check = ui.checkArchive('a'), checkRead = await nextCall()
  const finished = { ...a, status: 'archived', rev: 2 }
  checkRead.reply({ ...source, cards: [finished, b, c], archiveOperations: [] })
  await check
  assert.equal(ui.getSnapshot().archiveChecks.a, undefined)
  assert(!ui.isCardBusy('a'))
  ui.set({ cards: [a, { ...b, pendingAction: 'archive' }, c] })
  await assert.rejects(ui.moveToGroup(b, null))
  ui.set({ deletions: [{ cardId: 'c', token: 'confirmed' }] })
  await ui.moveCard('c', 20, 30, 0)
  assert.equal(calls.length, 0)
  ui.disposeOperations()

  // A tombstone of the other type may have a different revision. Undirected
  // writes from either endpoint must consult their own record.
  const mixed = open()
  const forward = { id: 'forward', a: ends[0], b: ends[1], directed: true, rev: 7, deleted: true }
  const reverse = { id: 'reverse', a: ends[1], b: ends[0], directed: true, rev: 2, deleted: false }
  const neutral = { id: 'neutral', a: ends[0], b: ends[1], directed: false, rev: 3, deleted: true }
  mixed.set({ edges: [forward, reverse, neutral] })
  mixed.set({ supportsEdgeTypes: false })
  assert.equal(await mixed.changeEdge('addEdge', ends[1], ends[0], undefined, false), null)
  assert.equal(calls.length, 0, 'older hosts silently ignore directed:false')
  mixed.set({ supportsEdgeTypes: true })
  const add = mixed.changeEdge('addEdge', ends[1], ends[0], undefined, false)
  const addRequest = await nextCall()
  const body = JSON.parse(addRequest.options.body)
  assert.deepEqual(body, { verb: 'addEdge', payload: { a: ends[1], b: ends[0], directed: false }, ifRev: 3 })
  const concurrent = { ...forward, rev: 8, deleted: false }
  addRequest.reply({ error: 'edge_type_conflict', conflicts: [concurrent] }, 409)
  assert.equal(await add, null)
  assert.deepEqual(mixed.getSnapshot().edges.find(e => e.id === 'forward'), concurrent)
  assert.equal(mixed.getSnapshot().toast.message, 'netTypeConflictUndirected')
  const refreshed = await nextCall()
  refreshed.reply({ ...source, edges: [concurrent, { ...reverse, rev: 3, deleted: true }, neutral], edgeTypes: ['directed', 'undirected'] })
  await tick()
  assert.deepEqual(mixed.getSnapshot().edges.filter(e => !e.deleted), [concurrent])
  mixed.disposeOperations()

  // A newer successful poll wins, while an unsuccessful poll cannot displace a
  // completed authority check. Neither order can acknowledge an invisible archive.
  for (const newerSucceeds of [true, false]) {
    const panel = open()
    const action = panel.changeNoteStatus(a, 'archive')
    const dropped = await nextCall()
    dropped.fail()
    const checking = await nextCall()
    const poll = panel.load({ background: true }), polling = await nextCall()
    if (newerSucceeds) {
      polling.reply({ ...source, cards: [finished, b, c] })
      await poll
      checking.reply(source)
    } else {
      polling.fail()
      await poll
      checking.reply({ ...source, cards: [finished, b, c] })
    }
    await action
    assert.equal(panel.findCard('a').status, 'archived')
    assert.equal(panel.getSnapshot().archiveChecks.a, undefined)
    panel.disposeOperations()
  }

  const recovery = open()
  const bound = { ...child, sessionId: 'session' }
  recovery.set({ threads: [bound, sibling], archivedSessionIds: new Set(['session']) })
  const interrupted = recovery.archiveThread(bound)
  const lost = await nextCall()
  lost.fail()
  const inflight = { ...bound, rev: 2, pendingAction: 'archive' }
  const rows = threads => ({ ...source, threads: [threads, sibling], archiveOperations: [] })
  const checkRow = await nextCall()
  checkRow.reply(rows(inflight))
  await interrupted
  assert.equal(recovery.getSnapshot().archiveChecks.a.outcome, 'pending')
  assert(!recovery.mayWriteCard('a', 'archiveThread', undefined, sibling.id))
  assert(recovery.mayWriteCard('a', 'restoreThread', undefined, bound.id))
  const reversed = recovery.restoreThread(inflight), retract = await nextCall()
  assert.equal(JSON.parse(retract.options.body).ifRev, 2)
  retract.reply({ ok: true, thread: { ...bound, rev: 3 } })
  await reversed
  const restore = recovery.restoreNativeSession({ ...bound, rev: 3 }), nativeWrite = await nextCall()
  nativeWrite.fail()
  const nativeCheck = await nextCall()
  const nativeSnapshot = { ...rows({ ...bound, rev: 3 }), nativeArchiveStatus: {
    nodeId: bound.id, sessionId: bound.sessionId, archived: true,
  } }
  nativeCheck.reply(nativeSnapshot)
  await restore
  recovery.set({ archivedSessionIds: new Set() })
  const retry = recovery.retryArchive('a'), recheck = await nextCall()
  assert.match(recheck.url, /nativeStatusFor=child/)
  recheck.reply(nativeSnapshot)
  const nativeRetry = await nextCall()
  assert.equal(JSON.parse(nativeRetry.options.body).verb, 'restoreNativeSession')
  nativeRetry.reply({ ok: true })
  const afterRetry = await nextCall()
  afterRetry.reply({ ...nativeSnapshot, nativeArchiveStatus: { ...nativeSnapshot.nativeArchiveStatus, archived: false } })
  await retry
  assert.equal(recovery.getSnapshot().archiveChecks.a, undefined)
  recovery.disposeOperations()

  const openedSessions = []
  const detail = open({ uiWorkspace: { openSession: id => openedSessions.push(id) } })
  detail.changeView('split')
  detail.openCanvas()
  detail.openCard(a.id, { cardId: a.id, nodeId: child.id, addChild: true })
  assert.equal(detail.getSnapshot().view, 'canvas')
  assert.equal(detail.getSnapshot().detailTab, 'outline')
  assert.equal(detail.getSnapshot().canvasReturn.nodeId, child.id)
  detail.changeView('split')
  detail.openCard(b.id)
  assert.equal(detail.getSnapshot().detailTab, 'outline')
  assert.equal(detail.getSnapshot().outlineTarget, null)
  detail.changeView('grid')
  detail.openCard(a.id)
  assert.equal(detail.getSnapshot().detailTab, 'overview')
  detail.set({ discussDraft: 'Question from the overview' })
  const overviewChat = detail.submitDiscussion(), overviewReply = await nextCall()
  detail.changeDetailTab('outline')
  overviewReply.reply({ ok: true, sessionId: 'overview-session' })
  await overviewChat
  assert.deepEqual(openedSessions, [])
  assert.equal(detail.getSnapshot().toast.actionLabel, 'openDiscussion')
  assert.equal(detail.getSnapshot().discussDraft, '')
  const nodeChat = detail.chatWithNode(a.id, child.id, 'First question'), nodeReply = await nextCall()
  detail.openCanvas(a.id)
  detail.openCard(a.id, { cardId: a.id, nodeId: child.id })
  nodeReply.reply({ ok: true, sessionId: 'late-node-session' })
  await nodeChat
  assert.deepEqual(openedSessions, [])
  const switchedChat = detail.chatWithNode(a.id, child.id, 'Another question'), switchedReply = await nextCall()
  detail.changeDetailTab('overview')
  detail.changeDetailTab('outline')
  switchedReply.reply({ ok: true, sessionId: 'switched-session' })
  await switchedChat
  assert.deepEqual(openedSessions, [])
  const currentChat = detail.chatWithNode(a.id, sibling.id, 'Current question'), currentReply = await nextCall()
  currentReply.reply({ ok: true, sessionId: 'current-node-session' })
  await currentChat
  assert.deepEqual(openedSessions, ['current-node-session'])
  const archiveOpenCard = detail.changeNoteStatus(a, 'archive'), archiveReply = await nextCall()
  detail.changeDetailTab('overview')
  archiveReply.reply({ ok: true, card: finished })
  await archiveOpenCard
  assert.equal(detail.getSnapshot().openCardId, null)
  detail.disposeOperations()

  const left = open()
  const pending = left.archiveThread(child), late = await nextCall()
  left.disposeOperations()
  assert(late.options.signal.aborted)
  late.reply({ ok: true, thread: { ...child, archivedAt: 'later', rev: 2 } })
  await pending
  assert.equal(left.getSnapshot().toast, null)
  assert.equal(left.getSnapshot().threads[0].rev, 1)
  assert.deepEqual(Object.keys(left.getSnapshot().operations), [])
} finally {
  globalThis.fetch = previousFetch
}
console.log('OK: per-card writes, independent composer and catalog, two-card edges, durable recovery, authority ordering and disposal')
