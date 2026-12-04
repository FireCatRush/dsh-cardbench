import assert from 'node:assert/strict'
import { createBoardController } from '../src/client/controller.js'
import { watchBoard } from '../src/client/board-refresh.js'
import { setTimeout as delay } from 'node:timers/promises'

// The write commits, another window deletes the card, and the successful write
// response arrives late. A 304 is valid only for the exact snapshot it described.
const fetchBefore = globalThis.fetch
const card = { id: 'late', title: 'Note', rev: 1, status: 'active' }
try {
  for (const verb of ['update', 'create', 'create-during-read']) {
    const ui = createBoardController(null, key => key, {})
    const written = Promise.withResolvers()
    const snapshot = Promise.withResolvers()
    let reads = 0
    globalThis.fetch = async (_path, options) => {
      if (options.body) return written.promise
      reads++
      if (reads === 1) return Response.json({ cards: verb === 'update' ? [card] : [] }, { headers: { etag: '"1"' } })
      if (reads === 2) return snapshot.promise
      return options.headers['if-none-match'] === '"3"'
        ? new Response(null, { status: 304 })
        : Response.json({ cards: [] }, { headers: { etag: '"3"' } })
    }
    await ui.load()
    let write
    if (verb === 'update') {
      ui.openCard(card.id)
      ui.beginDrawerEdit(card, 'title')
      ui.changeDrawerEdit({ value: 'Changed' })
      write = ui.saveDrawerEdit()
    } else {
      ui.set({ composer: card.title })
      write = ui.createNote()
    }
    const reading = ui.load({ background: true })
    const committed = Response.json({ ok: true, card: { ...card, rev: verb === 'update' ? 2 : 1 } })
    if (verb === 'create-during-read') {
      written.resolve(committed)
      await write
    }
    snapshot.resolve(Response.json({ cards: [] }, { headers: { etag: '"3"' } }))
    await reading
    if (verb !== 'create-during-read') {
      written.resolve(committed)
      await write
    }
    if (verb === 'update') assert.equal(ui.findCard(card.id), null, 'a delayed edit cannot recreate a known deleted card')
    await ui.load({ background: true })
    assert.equal(ui.findCard(card.id), null, 'the next poll must converge on the authoritative empty board')
  }
  // A foreground reload observes an external delete before our create receipt
  // arrives. Even an idle Host must be reconciled as soon as the receipt lands.
  const ui = createBoardController(null, key => key, {})
  const receipt = Promise.withResolvers(), foreground = Promise.withResolvers()
  const requests = []
  const empty = etag => Response.json({ cards: [] }, { headers: { etag, 'preference-applied': 'wait=8' } })
  globalThis.fetch = async (_path, options) => {
    if (options.body) return receipt.promise
    requests.push(options)
    if (requests.length === 1) return empty('"1"')
    if (requests.length === 2) return foreground.promise
    if (!options.headers['if-none-match']) return empty('"3"')
    return new Promise((_, reject) => {
      options.signal.throwIfAborted()
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once:true })
    })
  }
  await ui.load()
  ui.set({ composer:card.title })
  const writing = ui.createNote()
  const reading = ui.load()
  const stop = watchBoard(ui.load, { page:new EventTarget(), host:new EventTarget(), interval:60000 })
  try {
    assert.equal(requests.length, 2, 'the watcher must leave the foreground read in charge')
    foreground.resolve(empty('"3"'))
    await reading
    async function waitFor(check, message) {
      const deadline = Date.now() + 2000
      while (!check() && Date.now() < deadline) await delay(5)
      assert.ok(check(), message)
    }
    await waitFor(() => requests.length === 3, 'the watcher rearms immediately after a foreground read')
    assert.equal(requests[2].headers['if-none-match'], '"3"')
    receipt.resolve(Response.json({ ok:true, card }))
    await writing
    await waitFor(() => requests.length >= 4 && ui.findCard(card.id) === null, 'a late receipt triggers an authoritative read')
    assert.ok(requests[2].signal.aborted, 'the read at the obsolete local cursor is released')
    assert.equal(requests[3].headers['if-none-match'], undefined)
  } finally { stop(); ui.disposeOperations() }
  console.log('OK: late write receipts and overlapping reads converge after another window permanently deletes a card')
} finally {
  globalThis.fetch = fetchBefore
}
