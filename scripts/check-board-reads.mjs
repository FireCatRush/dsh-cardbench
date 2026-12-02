import assert from 'node:assert/strict'
import { createBoardController } from '../src/client/controller.js'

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
  console.log('OK: late write receipts and overlapping reads converge after another window permanently deletes a card')
} finally {
  globalThis.fetch = fetchBefore
}
