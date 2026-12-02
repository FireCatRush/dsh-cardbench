import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deleteExclusiveSession, inspectSessionDeletion } from '../src/host/session-delete.js'

export async function checkSessionDeletion() {
  const scratch = await mkdtemp(path.join(tmpdir(), 'cardbench-session-'))
  const sessionId = 'session-delete'
  const projectPath = path.join(scratch, 'project')
  const dir = path.join(scratch, 'sessions', 'project', sessionId)
  const file = path.join(dir, 'session.v4.jsonl')
  const header = { id: sessionId, cwd: projectPath, createdAt: 1000 }
  let opens = 0, closes = 0, owner, pinned = true, archived = true, cached = true, detached = false
  const workspace = { path: projectPath, sessionIds: [sessionId], detachSession() { detached = true } }
  const native = {
    async stat() {
      try { await access(file) } catch (e) { if (e.code === 'ENOENT') return; throw e }
      return { header: { ...header }, revision: 'a', location: { kind: 'jsonl', path: file } }
    },
    open() {
      opens++
      return { header, close() { closes++ } }
    },
  }
  const services = {
    sessionPersistence: native, sessions: { get: () => owner },
    workspaceRegistry: {
      list: () => [workspace], get pinnedSessionIds() { return pinned ? [sessionId] : [] },
      get archivedSessionIds() { return archived ? [sessionId] : [] },
      unpinSession() { pinned = false }, unarchiveSession() { archived = false },
    },
    storageDomain: { get: () => ({ table: () => ({
      get: () => cached && { identity: header }, delete() { cached = false },
    }) }) },
  }
  const ctx = { get: key => services[key], waterfall: async () => [] }
  try {
    await mkdir(dir, { recursive: true })
    await mkdir(projectPath)
    const keep = path.join(projectPath, 'keep.txt')
    const older = path.join(dir, 'session.v2.jsonl')
    await Promise.all([writeFile(keep, 'project'), writeFile(older, 'old history'), writeFile(file, 'new history')])
    const plan = await inspectSessionDeletion(ctx, sessionId, projectPath)
    await assert.rejects(inspectSessionDeletion(ctx, sessionId, scratch), { code: 'node_delete_session_unavailable' })
    owner = {}
    await assert.rejects(deleteExclusiveSession(ctx, plan), { code: 'node_delete_session_busy' })
    owner = null
    header.createdAt++
    await assert.rejects(deleteExclusiveSession(ctx, plan), { code: 'node_delete_session_changed' })
    header.createdAt--
    const unknown = path.join(dir, 'unrelated.file')
    await writeFile(unknown, 'keep')
    await assert.rejects(deleteExclusiveSession(ctx, plan), { code: 'node_delete_session_unavailable' })
    assert.equal(opens, closes)
    assert.equal(await readFile(older, 'utf8'), 'old history')
    assert.equal(await readFile(file, 'utf8'), 'new history')
    await rm(unknown)
    await deleteExclusiveSession(ctx, plan)
    await deleteExclusiveSession(ctx, plan)
    for (const gone of [file, older]) await assert.rejects(access(gone), { code: 'ENOENT' })
    assert.equal(await readFile(keep, 'utf8'), 'project')
    assert.deepEqual({ pinned, archived, cached, detached }, { pinned: false, archived: false, cached: false, detached: true })
    assert.equal(opens, closes)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
