#!/usr/bin/env node
/**
 * Repository self-check. Runs in CI via `npm run check`.
 *
 * Checks:
 *  1. repository text files outside generated/local directories are valid UTF-8 without BOM
 *  2. every .js/.mjs/.cjs file passes `node --check`
 *  3. every relative Markdown link resolves to an existing file
 *  4. every .json file parses
 *  5. external producers can safely attach and refresh a block on an older card
 *  6. root and child archives preserve ownership of native sessions
 *  7. concurrent title and body edits keep separate drafts and check their starting revisions
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, dirname, resolve, relative, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createBoard } from '../src/host/board.js'
import { registerRoutes } from '../src/host/routes.js'
import { createBoardController } from '../src/client/controller.js'
import { MAX_BODY, MAX_TITLE } from '../src/shared/protocol.js'
import { watchExternalSessionArchives } from '../src/client/archive-navigation.js'
import { checkGroups } from './check-groups.mjs'
import { checkCanvas } from './check-canvas.mjs'
import { checkArchiveOwnership } from './check-archive-ownership.mjs'
import { checkArchiveActivity } from './check-archive-activity.mjs'
import { checkNodeDeletion } from './check-node-delete.mjs'
import { checkSessionDeletion } from './check-session-delete.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Directories that are generated, local-only, or vendored third-party source.
const SKIP_DIRS = new Set(['.git', '.dev_content', 'node_modules', '.pnpm-store', '__pycache__', 'coverage', 'dist', 'build', 'dsh-src'])

const SYNTAX_EXTS = new Set(['.js', '.mjs', '.cjs'])
const errors = []
let fileCount = 0
let mdLinkCount = 0

function toPosix(p) {
  return p.split(sep).join('/')
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(full)
    } else if (entry.isFile() && entry.name !== '.git') {
      yield full
    }
  }
}

function checkMarkdownLinks(file, text) {
  // Ignore fenced code blocks and inline code so example links do not fail the check.
  const body = text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]*`/g, '')

  const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  for (const match of body.matchAll(linkRe)) {
    let target = match[1].trim().replace(/^<|>$/g, '')
    if (!target || target.startsWith('#')) continue
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue

    try {
      target = decodeURIComponent(target)
    } catch {
      // Keep the raw target; the existence check will report it if needed.
    }
    const clean = target.split('#')[0].split('?')[0]
    if (!clean) continue

    mdLinkCount++
    const resolved = resolve(dirname(file), clean)
    if (!existsSync(resolved)) {
      errors.push(`${toPosix(relative(root, file))}: broken relative link -> ${target}`)
    }
  }
}

for (const file of walk(root)) {
  const ext = extname(file).toLowerCase()
  // Product screenshots are binary. Markdown links to them are still checked.
  if (ext === '.png') continue
  const rel = toPosix(relative(root, file))
  const buf = readFileSync(file)

  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    errors.push(`${rel}: UTF-8 BOM found (must be UTF-8 without BOM)`)
  }

  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    errors.push(`${rel}: not valid UTF-8`)
    continue
  }
  fileCount++

  if (SYNTAX_EXTS.has(ext)) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(0, 4).join(' | ')
      errors.push(`${rel}: node --check failed -> ${detail}`)
    }
  }

  if (ext === '.json') {
    try {
      JSON.parse(text)
    } catch (error) {
      errors.push(`${rel}: invalid JSON -> ${error.message}`)
    }
  }

  if (ext === '.md') {
    checkMarkdownLinks(file, text)
  }
}

console.log(`checked ${fileCount} files, ${mdLinkCount} relative Markdown links`)

if (errors.length > 0) {
  console.error(`\n${errors.length} problem(s):`)
  for (const error of errors) console.error(`  - ${error}`)
  process.exit(1)
}

console.log('OK: UTF-8/no-BOM, syntax, JSON and Markdown links are clean')

function memoryDomain() {
  const tables = new Map()
  return { table(name) {
    if (!tables.has(name)) tables.set(name, new Map())
    const rows = tables.get(name)
    return {
      get: id => rows.get(id),
      entries: () => rows.entries(),
      put: (id, value) => rows.set(id, value),
      update(id, transform) {
        const value = transform(rows.get(id))
        rows.set(id, value)
        return value
      },
    }
  } }
}

// These contracts also run from a fresh checkout without a DSH profile.
await checkArchiveActivity(memoryDomain())
await import('./check-archive-requests.mjs')
await import('./check-client-operations.mjs')
await import('./check-release-versions.mjs')
for (const check of [checkGroups, checkCanvas]) {
  const domain = memoryDomain()
  await check(createBoard({}, domain), domain)
}

{
  const storage = memoryDomain()
  const board = createBoard({}, storage)
  const clock = Date.now
  const instant = clock()
  try {
    Date.now = () => instant
    const [first, second] = await Promise.all([
      board.createCard({ title: 'First canvas slot' }, 'human'),
      board.createCard({ title: 'Second canvas slot' }, 'agent'),
    ])
    assert.equal(second.order, first.order + 1)
    Date.now = () => instant - 1000
    const third = await createBoard({}, storage).createCard({ title: 'After reopening' }, 'human')
    assert.equal(third.order, second.order + 1)
  } finally { Date.now = clock }
}

{
  const board = createBoard({}, memoryDomain())
  const a = await board.createCard({ title: 'One' }, 'human')
  const b = await board.createCard({ title: 'Two' }, 'human')
  const first = { id: a.id, nodeId: 'Trial-A', title: 'First observation' }
  const results = await Promise.allSettled([board.createNode(first),
    board.createNode({ id: b.id, nodeId: 'trial-a', title: 'Other observation' })])
  assert.equal(results[0].status, 'fulfilled')
  assert.equal(results[1].reason?.code, 'invalid_payload')
  assert.equal((await board.createNode(first)).id, first.nodeId)
  await assert.rejects(board.createNode({ ...first, nodeId: b.id.toUpperCase() }), { code: 'invalid_payload' })
}

async function checkProducerContract() {
  const board = createBoard({}, memoryDomain())
  const { id, rev } = await board.createCard({ title: 'Legacy card', body: 'Old text', kind: 'reference' }, 'human')
  const block = { id: 'sample', type: 'example.reading', version: 2, data: { value: 7 } }
  const first = await board.insertBlock({ id, block, ifRev: rev })
  assert.equal(first.card.body, 'Old text')
  assert.equal(first.inserted, true)
  const replay = await board.insertBlock({ id, block, ifRev: rev })
  assert.equal(replay.inserted, false)
  assert.equal(replay.card.rev, first.card.rev)
  const changed = { ...block, data: { value: 8 } }
  await assert.rejects(() => board.replaceBlock({ id, block: changed, ifRev: rev }), { code: 'stale_revision' })
  const replacement = await board.replaceBlock({ id, block: changed, ifRev: first.card.rev })
  assert.deepEqual(replacement.card.blocks, [changed])
}
await checkProducerContract()
console.log('OK: external block insertion, replay and revision-checked replacement')

async function checkConcurrentCardEdits() {
  const board = createBoard({}, memoryDomain())
  const { id, rev } = await board.createCard({ title: 'Original title', body: 'Original body' }, 'human')
  const routes = new Map()
  registerRoutes({
    effect: register => register(),
    connection: { fetch: { register: route => routes.set(route.path, route.fetch) } },
  }, run => run(board))

  const writes = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (path, options) => {
    if (options.body) writes.push(JSON.parse(options.body))
    return routes.get(path)(new Request(new URL(path, 'http://cardbench.test'), options))
  }
  try {
    const titleWindow = createBoardController(null, key => key, {})
    const bodyWindow = createBoardController(null, key => key, {})
    for (const window of [titleWindow, bodyWindow]) {
      await window.load()
      window.openCard(id)
    }
    const title = 'Revised title'
    const body = '\n    indented body\n'
    titleWindow.beginDrawerEdit(titleWindow.findCard(id), 'title')
    titleWindow.changeDrawerEdit({ value: title })
    bodyWindow.beginDrawerEdit(bodyWindow.findCard(id), 'body')
    bodyWindow.changeDrawerEdit({ value: body })
    await bodyWindow.saveDrawerEdit()

    // Polling may replace the displayed card while the user is still typing.
    await titleWindow.load({ background: true })
    assert.equal(titleWindow.findCard(id).body, body)
    await titleWindow.saveDrawerEdit()
    assert.equal(titleWindow.getSnapshot().drawerError, 'errStale')
    assert.equal(titleWindow.getSnapshot().drawerEdit.value, title)
    assert.equal(board.getCard(id).card.title, 'Original title')

    await titleWindow.saveDrawerEdit()
    assert.equal(titleWindow.getSnapshot().drawerEdit, null)
    const stored = board.getCard(id).card
    assert.equal(stored.title, title)
    assert.equal(stored.body, body)
    assert.deepEqual(writes, [
      { verb: 'update', payload: { id, body }, ifRev: rev },
      { verb: 'update', payload: { id, title }, ifRev: rev },
      { verb: 'update', payload: { id, title }, ifRev: rev + 1 },
    ])

    const thread = await board.createNode({ id, nodeId: 'shared-name', title: 'Original name' })
    for (const ui of [titleWindow, bodyWindow]) {
      await ui.load()
      ui.startRename(thread)
    }
    titleWindow.set({ renameDraft: 'My name' })
    bodyWindow.set({ renameDraft: 'Other name' })
    await bodyWindow.saveRename()
    await titleWindow.load({ background: true })
    await titleWindow.saveRename()
    assert.equal(titleWindow.getSnapshot().drawerError, 'renameConflict')
    assert.equal(titleWindow.getSnapshot().renameDraft, 'My name')
    assert.equal(board.getCard(id).threads[0].title, 'Other name')
    await titleWindow.saveRename()
    assert.equal(board.getCard(id).threads[0].title, 'My name')
    assert.deepEqual(writes.slice(-3).map(write => write.ifRev), [1, 1, 2])

    const validTitle = 'x'.repeat(MAX_TITLE - 2) + '😺'
    const validBody = 'y'.repeat(MAX_BODY - 2) + '😺'
    const before = writes.length
    for (const [text, error] of [[validTitle + '!', 'composerTitleLimit'], ['Ok\r\n' + validBody + '!', 'composerBodyLimit']]) {
      titleWindow.set({ composer: text })
      assert.equal(titleWindow.splitNote(text).sizeError, error)
      await titleWindow.createNote()
      assert.equal(titleWindow.getSnapshot().composer, text)
      assert.equal(writes.length, before)
    }
    titleWindow.set({ composer: validTitle + '\r\n' + validBody })
    await titleWindow.createNote()
    assert.equal(writes.length, before + 1)
    assert.equal(board.snapshot().cards.find(card => card.title === validTitle)?.body, validBody)
    assert.equal(titleWindow.getSnapshot().composer, '')
  } finally {
    globalThis.fetch = originalFetch
  }
}
await checkConcurrentCardEdits()
await import('./check-board-reads.mjs')
await import('./check-board-live.mjs')
await import('./check-board-sync.mjs')
await import('./check-board-replica.mjs')
console.log('OK: concurrent edits and renames retain drafts; over-limit notes keep the complete text until corrected')

async function checkNodeArchives() {
  const archived = new Set(['external'])
  const events = new EventEmitter()
  const nativeRenames = []
  const services = {
    sessionController: { rename(input) { nativeRenames.push(input) } },
    workspaceRegistry: { get archivedSessionIds() { return [...archived] } },
    workspaceController: {
      archiveSession({ sessionId }) {
        if (!archived.has(sessionId)) {
          archived.add(sessionId)
          events.emit('workspace/session-archived', { sessionId })
        }
      },
      async unarchiveSession({ sessionId }) {
        if (archived.has(sessionId)) {
          await Promise.all(events.listeners('workspace/session-unarchiving').map(fn => fn({ sessionId })))
          archived.delete(sessionId)
        }
      },
    },
  }
  const domain = memoryDomain()
  const board = createBoard({
    get: name => services[name],
    on(name, fn) {
      events.on(name, fn)
      return () => events.off(name, fn)
    },
  }, domain)
  const card = await board.createCard({ title: 'Ideas' }, 'human')
  const threads = domain.table('threads')
  for (const [id, sessionId] of [[card.id, 'root'], ['child', 'child'], ['external', 'external'], ['draft', null]]) {
    threads.put(id, {
      id, cardId: card.id, kind: id === card.id ? 'root' : 'idea', sessionId,
      ...(id === card.id ? {} : { parentThreadId: card.id }),
      title: id, createdAt: card.createdAt, rev: 1,
    })
  }
  const change = (id, archive) => board.setThreadArchived(id, threads.get(id).rev, archive)
  await change(card.id, true)
  assert.deepEqual(archived, new Set(['external', 'root']))
  // An old panel can submit a fork directly, or implicitly through a draft's nearest bound ancestor.
  for (const source of [{ sourceThreadId: 'external' }, { sourceThreadId: card.id }, { nodeId: 'draft' }]) {
    await assert.rejects(board.discuss({ cardId: card.id, message: 'stale start', ...source }), { code: 'invalid_payload' })
  }
  await change('draft', true)
  await change('external', true)
  await change('external', false)
  assert.deepEqual(archived, new Set(['external', 'root']))
  const torn = await board.changeCardStatus(card.id, card.rev, 'archive')
  assert.equal(torn.ok, true)
  assert.deepEqual(archived, new Set(['external', 'root', 'child']))
  const restored = await board.changeCardStatus(card.id, torn.card.rev, 'restore')
  assert.equal(restored.ok, true)
  assert.deepEqual(archived, new Set(['external', 'root']))
  assert.ok(threads.get(card.id).archivedAt)
  assert.ok(threads.get('draft').archivedAt)
  await change(card.id, false)
  assert.deepEqual(archived, new Set(['external']))

  const restoreNative = id => board.restoreNativeSession(id, threads.get(id).rev)
  const before = structuredClone(board.snapshot())
  await assert.rejects(restoreNative('draft'), { code: 'invalid_payload' })
  await assert.rejects(board.restoreNativeSession('external', threads.get('external').rev - 1), { code: 'stale_revision' })
  const unarchive = services.workspaceController.unarchiveSession
  services.workspaceController.unarchiveSession = () => { throw new Error('offline') }
  await assert.rejects(restoreNative('external'), { code: 'session_sync_failed' })
  assert.ok(archived.has('external'))
  services.workspaceController.unarchiveSession = unarchive
  await restoreNative('external')
  assert.equal(archived.size, 0)
  assert.deepEqual(board.snapshot(), before)

  await change(card.id, true)
  await assert.rejects(restoreNative(card.id), { code: 'session_sync_failed' })
  assert.ok(archived.has('root'))

  // A stale window cannot unarchive a session while another window tears off its card.
  const discussion = { id: 'regular', cardId: card.id, kind: 'discussion', sessionId: 'session-regular',
    title: 'Original', rev: 1, createdAt: card.createdAt }
  threads.put(discussion.id, discussion)
  const archivedThread = await change(discussion.id, true)
  await assert.rejects(board.renameThread(discussion.id, archivedThread.rev, 'While archived'), { code: 'invalid_payload' })
  assert.deepEqual(threads.get(discussion.id), archivedThread)
  const activeThread = await change(discussion.id, false)
  const tearing = board.changeCardStatus(card.id, restored.card.rev, 'archive')
  await assert.rejects(restoreNative('child'), { code: 'invalid_payload' })
  const tornAgain = await tearing
  assert(tornAgain.ok)
  assert.ok(archived.has('child'))
  await assert.rejects(board.renameThread(discussion.id, activeThread.rev, 'From another window'), { code: 'invalid_payload' })
  assert.deepEqual(threads.get(discussion.id), activeThread)
  assert.deepEqual(nativeRenames, [])
  await board.changeCardStatus(card.id, tornAgain.card.rev, 'restore')
  const renamed = await board.renameThread(discussion.id, activeThread.rev, 'After restoring')
  assert.equal(renamed.title, 'After restoring')
  assert.deepEqual(nativeRenames, [{ sessionId: discussion.sessionId, title: renamed.title }])
}
await checkNodeArchives()
console.log('OK: node and card archives preserve independent native session ownership')
await checkArchiveOwnership()
await import('./check-node-recovery.mjs')
await import('./check-discussion-replay.mjs')
await import('./check-card-create.mjs')
await import('./check-node-tree.mjs')
await import('./check-board-projection.mjs')
await checkNodeDeletion()
await checkSessionDeletion()

// A DSH sidebar archive can finish during workspace registration, after the initial source check.
async function checkArchiveBeforeFork() {
  const projectPath = await mkdtemp(join(tmpdir(), 'cardbench-fork-'))
  try {
    const registry = { archivedSessionIds: [] }
    let forks = 0
    const services = {
      workspaceRegistry: registry,
      workspaceController: { create() {
        registry.archivedSessionIds.push('parent')
        return { created: false, workspace: { workspaceId: 'work' } }
      } },
      sessionController: { fork() { forks++; return { sessionId: 'unexpected' } }, prompt() {} },
      sessions: { get() {}, flush() {} }, sessionPersistence: {},
    }
    const domain = memoryDomain()
    const board = createBoard({ get: name => services[name] }, domain)
    const card = await board.createCard({ title: 'Fork race' }, 'human')
    domain.table('cards').put(card.id, { ...card, projectPath })
    domain.table('threads').put('source', { id: 'source', cardId: card.id, kind: 'discussion', sessionId: 'parent', rev: 1 })
    await assert.rejects(board.discuss({ cardId: card.id, sourceThreadId: 'source', message: 'fork' }), { code: 'invalid_payload' })
    assert.equal(forks, 0)
    assert.equal(board.getCard(card.id).card.pendingDiscussion, undefined)
  } finally {
    await rm(projectPath, { recursive: true, force: true })
  }
}
await checkArchiveBeforeFork()

function snapshotSource(initial) {
  let snapshot = initial
  const listeners = new Set()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    publish(value) {
      snapshot = value
      for (const listener of listeners) listener()
    },
    get listenerCount() { return listeners.size },
  }
}

function checkNativeArchiveFeed() {
  const list = snapshotSource({ phase: 'ready', archivedSessionIds: ['old'] })
  const ui = createBoardController(null, key => key, {
    workspaces: { list },
    uiWorkspace: { openSession() { assert.fail('an archived session must be restored before opening') } },
  })
  const stop = ui.followSessionArchives(list)
  const initial = ui.getSnapshot().archivedSessionIds
  assert.deepEqual([...initial], ['old'])
  list.publish({ phase: 'pending', archivedSessionIds: [] })
  list.publish({ phase: 'ready', archivedSessionIds: ['old'] })
  assert.equal(ui.getSnapshot().archivedSessionIds, initial)
  list.publish({ phase: 'ready', archivedSessionIds: ['new'] })
  assert.deepEqual([...ui.getSnapshot().archivedSessionIds], ['new'])
  assert.equal(ui.openSession('new'), false)
  assert.equal(ui.getSnapshot().drawerError, 'nativeSessionArchived')
  stop()
  assert.equal(list.listenerCount, 0)
}
checkNativeArchiveFeed()
console.log('OK: DSH archive changes reach the board without changing card records')

async function checkExternalArchiveNavigation(userNavigated) {
  const panelInfo = snapshotSource({ activePanelId: 'cardbench' })
  const sessions = snapshotSource({ byId: { root: { id: 'root', retainedBy: { mainView: 1 } } } })
  const workspaces = snapshotSource({ archivedSessionIds: [] })
  const host = new EventTarget()
  const selected = []
  const stop = watchExternalSessionArchives({ panelInfo, selectPanel: id => selected.push(id) }, workspaces, sessions, host)
  if (userNavigated) host.dispatchEvent(new Event('pointerdown'))
  workspaces.publish({ archivedSessionIds: ['root'] })
  sessions.publish({ byId: {} })
  panelInfo.publish({ activePanelId: null })
  await Promise.resolve()
  assert.deepEqual(selected, userNavigated ? [] : ['cardbench'])
  stop()
}
await checkExternalArchiveNavigation(false)
await checkExternalArchiveNavigation(true)
console.log('OK: external archive preserves the active board and respects deliberate navigation')

function checkProjectSessionNavigation() {
  const opened = []
  const archivedSessionIds = []
  const ui = createBoardController(null, key => key, {
    uiWorkspace: { openSession(id) { opened.push(id) } },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds }) } },
  })
  const card = { id: 'card', projectPath: 'project' }
  const linked = (kind, sessionId) => ({ kind, sessionId, cardId: card.id })
  const child = linked('idea', 'child')
  const discussion = linked('discussion', 'main')
  const root = linked('root', 'root')
  ui.set({ threads: [child, discussion, root] })
  ui.openProject(card)
  archivedSessionIds.push('root')
  ui.openProject(card)
  ui.set({ threads: [child, { ...discussion, archivedAt: 'today' }, root] })
  ui.openProject(card)
  archivedSessionIds.push('child')
  ui.openProject(card)
  assert.equal(ui.getSnapshot().drawerError, 'projectNoSession')
  assert.deepEqual(opened, ['root', 'main', 'child'])
}
checkProjectSessionNavigation()
console.log('OK: opening a card project uses only its linked active sessions')
