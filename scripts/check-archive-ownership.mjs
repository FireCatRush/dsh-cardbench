import assert from 'node:assert/strict'
import { createBoard } from '../src/host/board.js'

class Rows extends Map {
  put(id, row) { this.set(id, row) }
  async update(id, mutate) {
    const row = mutate(this.get(id))
    if (this.rejectWrite?.(row)) throw new Error('claim write interrupted')
    this.set(id, row)
    return row
  }
}

async function fixture(scope) {
  const cards = new Rows(), threads = new Rows()
  const domain = { table: name => ({ cards, threads })[name] }
  const sessionId = 'session-a', threadId = 'thread-a'
  const archived = new Set()
  const listeners = new Map()
  const entered = Promise.withResolvers()
  let tail = Promise.resolve()
  function enqueue(fn) {
    const running = tail.then(fn)
    tail = running.catch(() => {})
    return running
  }
  async function emit(name) {
    await Promise.all([...listeners].filter(([, event]) => event === name).map(([fn]) => fn({ sessionId })))
  }
  function nativeArchive(beforeCommit) {
    return enqueue(async () => {
      if (!archived.has(sessionId)) {
        await beforeCommit
        archived.add(sessionId)
        await emit('workspace/session-archived')
      }
      return { archivedSessionIds: [...archived] }
    })
  }
  const native = {
    archiveSession() { entered.resolve(); return nativeArchive() },
    unarchiveSession() {
      return enqueue(async () => {
        if (!archived.has(sessionId)) return
        await emit('workspace/session-unarchiving')
        archived.delete(sessionId)
      })
    },
  }
  const services = { workspaceRegistry: { get archivedSessionIds() { return [...archived] } }, workspaceController: native }
  const ctx = {
    get: name => services[name],
    on(name, fn) {
      listeners.set(fn, name)
      return () => listeners.delete(fn)
    },
  }
  let board = createBoard(ctx, domain)
  const card = await board.createCard({ title: 'Archive ownership' }, 'human')
  threads.put(threadId, { id: threadId, cardId: card.id, title: 'Discussion', kind: 'discussion',
    rev: 1, sessionId, createdAt: card.createdAt, archivedAt: null })
  const owned = () => scope === 'card' ? cards.get(card.id).archiveOwnedSessionIds?.includes(sessionId) === true
    : Boolean(threads.get(threadId).nativeArchivedAt)
  async function change(archive) {
    if (scope === 'thread') return board.setThreadArchived(threadId, threads.get(threadId).rev, archive)
    const result = await board.changeCardStatus(card.id, cards.get(card.id).rev, archive ? 'archive' : 'restore')
    if (!result.ok) throw new Error(result.message)
    return result
  }
  return { owned, change, archived, listeners, entered, nativeArchive, native, ctx, sessionId,
    rejectClaimWrites(reject) {
      cards.rejectWrite = row => reject && row.archiveOwnedSessionIds?.includes(sessionId)
      threads.rejectWrite = row => reject && row.nativeArchivedAt
    },
    rejectReleaseWrites(reject) {
      cards.rejectWrite = row => reject && !row.archiveOwnedSessionIds?.includes(sessionId)
      threads.rejectWrite = row => reject && !row.nativeArchivedAt
    },
    rejectFinalRestore(reject) {
      cards.rejectWrite = row => reject && !row.pendingAction && row.status === 'active'
      threads.rejectWrite = row => reject && !row.pendingAction && !row.archivedAt
    },
    reopen() { board = createBoard(ctx, domain) },
    restoreExplicitly() { return board.restoreNativeSession(threadId, threads.get(threadId).rev) },
  }
}

/** The native write event distinguishes a mutation from an identical controller response on a no-op. */
export async function checkArchiveOwnership() {
  for (const scope of ['card', 'thread']) {
    const own = await fixture(scope)
    await own.change(true)
    assert.ok(own.owned())
    own.reopen()
    await own.change(false)
    assert.equal(own.archived.size, 0)
    assert.equal(own.listeners.size, 0)

    const raced = await fixture(scope)
    const commit = Promise.withResolvers()
    const external = raced.nativeArchive(commit.promise)
    const ours = raced.change(true)
    await raced.entered.promise
    commit.resolve()
    await Promise.all([external, ours])
    assert.equal(raced.owned(), false)
    raced.reopen()
    await raced.change(false)
    assert.ok(raced.archived.has(raced.sessionId))
    await raced.restoreExplicitly()
    assert.equal(raced.archived.size, 0)

    const interrupted = await fixture(scope)
    interrupted.rejectClaimWrites(true)
    await assert.rejects(interrupted.change(true), /claim write interrupted/)
    assert.ok(interrupted.archived.has(interrupted.sessionId))
    assert.equal(interrupted.owned(), false)
    assert.equal(interrupted.listeners.size, 0)
    interrupted.rejectClaimWrites(false)
    interrupted.reopen()
    await interrupted.change(true)
    await interrupted.change(false)
    assert.ok(interrupted.archived.has(interrupted.sessionId))
    await interrupted.restoreExplicitly()
    assert.equal(interrupted.archived.size, 0)

    const release = await fixture(scope)
    await release.change(true)
    release.rejectReleaseWrites(true)
    await assert.rejects(release.change(false), /claim write interrupted/)
    assert.ok(release.archived.has(release.sessionId))
    assert.ok(release.owned())
    // The external archive request is now an idempotent no-op. No new owner took over.
    await release.nativeArchive()
    release.rejectReleaseWrites(false)
    release.reopen()
    await release.change(false)
    assert.equal(release.archived.size, 0)
    assert.equal(release.owned(), false)

    // Here native restore did commit. An external rearchive is a fresh transition.
    const rearchived = await fixture(scope)
    await rearchived.change(true)
    rearchived.rejectFinalRestore(true)
    await assert.rejects(rearchived.change(false), /claim write interrupted/)
    assert.equal(rearchived.archived.size, 0)
    assert.equal(rearchived.owned(), false)
    await rearchived.nativeArchive()
    rearchived.rejectFinalRestore(false)
    rearchived.reopen()
    await rearchived.change(false)
    assert.ok(rearchived.archived.has(rearchived.sessionId))
  }
  const unavailable = await fixture('card')
  delete unavailable.ctx.on
  await unavailable.change(true)
  await unavailable.change(false)
  assert.equal(unavailable.owned(), false)
  assert.ok(unavailable.archived.has(unavailable.sessionId))

  const refused = await fixture('thread')
  const archive = refused.native.archiveSession
  refused.native.archiveSession = async () => { throw new Error('native archive refused') }
  await assert.rejects(refused.change(true), /native archive refused/)
  assert.equal(refused.owned(), false)
  assert.equal(refused.listeners.size, 0)
  refused.native.archiveSession = archive
  await refused.change(true)
  assert.ok(refused.owned())
  const restore = refused.native.unarchiveSession
  refused.native.unarchiveSession = async () => { throw new Error('offline before native admission') }
  await assert.rejects(refused.change(false), /offline before native admission/)
  assert.ok(refused.owned())
  refused.native.unarchiveSession = restore
  await refused.change(false)
  assert.equal(refused.archived.size, 0)

  for (const reason of ['already-active', 'session/not-found']) {
    const gone = await fixture('thread')
    await gone.change(true)
    if (reason === 'already-active') {
      gone.archived.clear()
      gone.native.unarchiveSession = () => assert.fail('no native restore is needed')
    } else {
      gone.native.unarchiveSession = async () => { throw Object.assign(new Error('missing'), { code: reason }) }
    }
    await gone.change(false)
    assert.equal(gone.owned(), false)
    assert.equal(gone.listeners.size, 0)
  }
}
