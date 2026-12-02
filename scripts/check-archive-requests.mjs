import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createArchiveRequests } from '../src/client/archive-request.js'
import { keepBoardOnArchive, stopArchiveNavigation } from '../src/client/archive-navigation.js'
import { createTransport } from '../src/client/transport.js'

const card = { id: 'parent', rev: 3, status: 'active' }
const thread = { id: 'child', cardId: card.id, rev: 5, sessionId: 'session', archivedAt: null }
const archive = { kind: 'card', action: 'archive', record: card }
const archiveThread = { kind: 'thread', action: 'archive', record: thread }
const restoreNative = { kind: 'native', action: 'restore', record: thread }
const archived = { ...card, rev: 4, status: 'archived' }
const snapshot = { cards: [card], threads: [thread], archiveOperations: [] }

// Exercise actual fetch/decode, including implementations which ignore abort
// until they eventually produce the entire late response.
const previous = globalThis.fetch
const calls = []
let dispatch, view
globalThis.fetch = async (url, init) => {
  assert.ok(init.signal instanceof AbortSignal)
  calls.push({ url, init })
  if (init.method === 'POST') return dispatch(JSON.parse(init.body))
  assert.equal(init.cache, 'no-store')
  assert.equal(new Headers(init.headers).has('if-none-match'), false)
  return view()
}
const requests = createArchiveRequests({ ...createTransport(key => key), writeTimeout: 20, readTimeout: 20 })
try {
  const late = Promise.withResolvers()
  dispatch = () => late.promise
  view = () => Response.json({ ...snapshot, archiveOperations: [{ verb: 'archive', cardId: card.id }] })
  const events = []
  const result = await requests.run(archive, { onChecking: () => events.push('checking'), onWriteEnd: ok => events.push(ok) })
  assert.deepEqual(events, [false, 'checking'])
  assert.equal(calls[0].init.signal.aborted, true)
  assert.deepEqual(calls.map(c => c.init.method || 'GET'), ['POST', 'GET'])
  assert.deepEqual(JSON.parse(calls[0].init.body), { verb: 'archive', payload: { id: card.id }, ifRev: card.rev })
  assert.equal(result.outcome, 'running', 'a queued command can have no persisted change yet')
  late.resolve(Response.json({ ok: true, card: archived }))
  await tick()
  assert.deepEqual(events, [false, 'checking'])
  assert.equal(result.row.rev, card.rev)

  for (const [target, changes, outcome] of [
    [archive, { cards: [archived] }, 'confirmed'],
    [{ ...archive, record: archived, action: 'restore' }, { cards: [{ ...card, rev: 5 }] }, 'confirmed'],
    [archive, { cards: [{ ...card, rev: 4, pendingAction: 'archive' }] }, 'pending'],
    [archive, { archiveOperations: undefined }, 'unchanged'],
    [archive, { cards: [{ ...card, rev: 6 }] }, 'changed'],
    [archive, { cards: [] }, 'missing'],
    [archiveThread, { threads: [{ ...thread, rev: 6, nativeArchivedAt: 'today' }] }, 'pending'],
    [archiveThread, { threads: [{ ...thread, rev: 6, archivedAt: 'today' }] }, 'confirmed'],
    [archiveThread, { threads: [{ ...thread, rev: 6, cardId: 'promoted', archivedAt: 'today' }] }, 'changed'],
    [archiveThread, { threads: [] }, 'missing'],
    [restoreNative, { nativeArchiveStatus: { nodeId:thread.id, sessionId:thread.sessionId, archived:false } }, 'confirmed'],
    [restoreNative, { nativeArchiveStatus: { nodeId:thread.id, sessionId:thread.sessionId, archived:true } }, 'unchanged'],
    [restoreNative, { nativeArchiveStatus: null }, 'unknown'],
    [restoreNative, {}, 'unknown'],
    [restoreNative, { nativeArchiveStatus: { nodeId:thread.id, sessionId:'another', archived:false } }, 'unknown'],
  ]) {
    view = () => Response.json({ ...snapshot, ...changes })
    const checked = await requests.check(target)
    assert.equal(checked.outcome, outcome)
    assert.equal(checked.verified, true)
    assert.equal(calls.at(-1).url.includes('?nativeStatusFor=' + thread.id), target.kind === 'native')
  }
  assert.equal(calls.filter(c => c.init.method === 'POST').length, 1, 'rechecking never resubmits the original command')

  dispatch = () => Response.json({ ok: true, card: archived })
  assert.equal((await requests.run(archive)).outcome, 'confirmed')
  for (const receipt of [{ ok:true }, { ok:true, thread }]) {
    dispatch = () => Response.json(receipt)
    view = () => Response.json({ ...snapshot, nativeArchiveStatus:null })
    const missing = await requests.run(restoreNative)
    assert.equal(missing.outcome, 'unknown', 'a successful unarchive of a missing native session acknowledges only its marker')
    assert.equal(missing.verified, true)
    assert.ok(calls.at(-1).url.endsWith('?nativeStatusFor=' + thread.id))
    view = () => Response.json({ ...snapshot, nativeArchiveStatus:{ nodeId:thread.id, sessionId:thread.sessionId, archived:false } })
    const available = await requests.run(restoreNative)
    assert.equal(available.verified, true)
    assert.equal(available.outcome, 'confirmed')
  }
  dispatch = () => Response.json({ ok: true })
  view = () => Response.json(snapshot)
  assert.equal((await requests.run(archive)).outcome, 'unchanged', 'a malformed success receipt needs fresh verification')
  dispatch = () => Response.json({ ok:false, error:'stale_revision', card }, { status:409 })
  await assert.rejects(requests.run(archive), { code:'stale_revision' })
  assert.equal(calls.at(-1).init.method, 'POST')

  dispatch = () => { throw Error('connection lost') }
  view = () => new Promise(() => {})
  assert.equal((await requests.run(archiveThread)).outcome, 'unknown')
  assert.ok(calls.at(-1).init.signal.aborted, 'failed confirmation releases the transport')
  const readStarted = Promise.withResolvers(), readLifetime = new AbortController()
  view = () => { readStarted.resolve(); return new Promise(() => {}) }
  const check = requests.check(archiveThread, { signal:readLifetime.signal })
  await readStarted.promise
  readLifetime.abort()
  assert.equal((await check).outcome, 'cancelled')
  assert.ok(calls.at(-1).init.signal.aborted)
  const lifetime = new AbortController()
  const writeStarted = Promise.withResolvers()
  dispatch = () => { writeStarted.resolve(); return new Promise(() => {}) }
  const cancelled = requests.run(archive, { signal: lifetime.signal })
  await writeStarted.promise
  lifetime.abort()
  assert.equal((await cancelled).outcome, 'cancelled')
  assert.equal(calls.at(-1).init.method, 'POST', 'unload starts no follow-up read')
  assert.equal(calls.at(-1).init.signal.aborted, true)
  const unloaded = calls.length
  assert.equal((await requests.run(archive, { signal:lifetime.signal })).outcome, 'cancelled')
  assert.equal(calls.length, unloaded)
} finally {
  globalThis.fetch = previous
}

const subscribers = new Set()
function store(data) {
  return { getSnapshot: () => data, subscribe(fn) {
    const subscription = () => fn()
    subscribers.add(subscription)
    return () => subscribers.delete(subscription)
  } }
}
const host = new EventTarget()
const services = { layout: { panelInfo: store({ activePanelId:'cardbench' }) },
  workspaces: { list:store({ archivedSessionIds:[] }) },
  sessions: { list:store({ byId:{ session:{ retainedBy:{ mainView:1 } } } }) } }
const waiting = keepBoardOnArchive(services, [thread.sessionId], host)
assert.equal(subscribers.size, 2)
waiting(true)
assert.equal(subscribers.size, 0, 'release temporary navigation subscriptions when the write times out')
const acknowledged = keepBoardOnArchive(services, [thread.sessionId], host)
acknowledged()
stopArchiveNavigation(services)
assert.equal(subscribers.size, 0, 'unmount releases the acknowledgement grace timer and its subscriptions')
console.log('OK: bounded archive receipts, fresh verification, explicit recheck, native identity and navigation cleanup')
