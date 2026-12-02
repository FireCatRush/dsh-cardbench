import { lstat, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { BoardError } from './errors.js'

// The two supported JSONL backends publish immutable generations in one directory per session.
const generation = /^session(?:\.v[1-9]\d*)?\.jsonl(?:\.zstd)?$/u

function unavailable(message) {
  throw new BoardError(409, 'node_delete_session_unavailable', { message })
}

function busy() {
  throw new BoardError(409, 'node_delete_session_busy', {
    message: 'DSH still owns this session. Let its work finish. If it stays open, restart DSH and retry the deletion.',
  })
}

function checkConfirmedRevision(snapshot, target) {
  if (snapshot.revision !== target.revision) {
    throw new BoardError(409, 'node_delete_session_changed', { message: 'The session log changed. Review the deletion again.' })
  }
}

function checkConfirmedIdentity(header, target) {
  if (header?.id !== target.sessionId) unavailable('The storage backend returned an unrelated session.')
  if (header.createdAt !== target.createdAt || !samePath(header.cwd, target.projectPath)) {
    throw new BoardError(409, 'node_delete_session_changed', { message: 'The original session was replaced. Review the new deletion scope.' })
  }
}

function sessionServices(ctx) {
  const persistence = ctx.get?.('sessionPersistence')
  const sessions = ctx.get?.('sessions')
  const registry = ctx.get?.('workspaceRegistry')
  if (!persistence?.stat || !persistence.open || !sessions?.get || !registry?.list || !ctx.waterfall) {
    unavailable('DSH session storage or workspace activity information is unavailable.')
  }
  return { persistence, sessions, registry }
}

function samePath(a, b) {
  return typeof a === 'string' && typeof b === 'string' && path.isAbsolute(a) && path.isAbsolute(b) &&
    path.relative(a, b) === ''
}

function ownedArtifact(snapshot, sessionId, projectPath) {
  const { header, location } = snapshot
  if (header?.id !== sessionId || !samePath(header.cwd, projectPath) || !Number.isSafeInteger(header.createdAt)) {
    unavailable('The stored session identity or project does not match this node.')
  }
  if (!location) busy()
  if (location.kind !== 'jsonl' || !path.isAbsolute(location.path) || !generation.test(path.basename(location.path)) ||
    path.basename(path.dirname(location.path)) !== sessionId || !/^[\w-]+$/u.test(sessionId)) {
    unavailable('DSH did not report a supported per-session JSONL artifact.')
  }
  const relative = path.relative(projectPath, location.path)
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
    unavailable('This artifact is inside the shared project directory.')
  }
  return location.path
}

/** Capture the storage identity from DSH, never from a path supplied by the caller of the HTTP route. */
export async function inspectSessionDeletion(ctx, sessionId, projectPath) {
  const { persistence, sessions } = sessionServices(ctx)
  const item = await persistence.stat(sessionId)
  if (!item) {
    if (sessions.get(sessionId)) busy()
    return { sessionId, projectPath, createdAt: null }
  }
  ownedArtifact(item, sessionId, projectPath)
  return { sessionId, projectPath, createdAt: item.header.createdAt, revision: item.revision }
}

async function clearSessionReferences(ctx, registry, target) {
  const { sessionId, createdAt, projectPath } = target
  for (const workspace of registry.list()) {
    // Its public session list filters absent headers on restart. Detach by the recorded project as well.
    if (samePath(workspace.path, projectPath) || workspace.sessionIds.includes(sessionId)) {
      await workspace.detachSession(sessionId)
    }
  }
  if (registry.pinnedSessionIds.includes(sessionId)) await registry.unpinSession(sessionId)
  if (registry.archivedSessionIds.includes(sessionId)) await registry.unarchiveSession(sessionId)
  const cache = ctx.get('storageDomain')?.get?.('session_projcache')?.table('sessions')
  const identity = cache?.get(sessionId)?.identity
  if (identity && samePath(identity.cwd, projectPath) && (createdAt === null || identity.createdAt === createdAt)) {
    await cache.delete(sessionId)
  }
}

async function removeGenerations(artifact, sessionId) {
  const dir = path.dirname(artifact)
  // Reject junctions and symlinks, including a redirected ancestor. Delete named session files only.
  if (!samePath(await realpath(dir), dir) || path.basename(dir) !== sessionId) unavailable('The session directory is redirected.')
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile() || (!generation.test(entry.name) && entry.name !== 'session.lock')) {
      unavailable('The session directory contains an unrecognized file. No files were removed from it.')
    }
  }
  if (!(await lstat(artifact)).isFile()) unavailable('The session generation is not a regular file.')
  // If a deletion fails or the process stops, stat() must still find the newest generation.
  const files = entries.filter(e => generation.test(e.name) && e.name !== path.basename(artifact))
  for (const file of files) await unlink(path.join(dir, file.name))
  await unlink(artifact)
}

export async function assertSessionDeletionReady(ctx, { sessionId }) {
  const { sessions } = sessionServices(ctx)
  if (sessions.get(sessionId)) busy()
  const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
  if (activity.length) busy()
}

/** Delete one confirmed, exclusively bound native session while holding DSH's cross-process write lease. */
export async function deleteExclusiveSession(ctx, target) {
  const { sessionId, projectPath } = target
  const { persistence, sessions, registry } = sessionServices(ctx)
  await assertSessionDeletionReady(ctx, target)
  const current = await persistence.stat(sessionId)
  if (current) {
    checkConfirmedIdentity(current.header, target)
    const artifact = ownedArtifact(current, sessionId, projectPath)
    checkConfirmedRevision(current, target)
    let handle
    try {
      handle = await persistence.open(sessionId, 'write')
      checkConfirmedIdentity(handle.header, target)
      if (sessions.get(sessionId)) busy()
      // A write-open can migrate an old generation. Resolve the authoritative artifact again under its lease.
      const locked = await persistence.stat(sessionId)
      if (!locked) unavailable('The session disappeared while acquiring its write lease.')
      checkConfirmedIdentity(locked.header, target)
      const selected = ownedArtifact(locked, sessionId, projectPath)
      if (!samePath(path.dirname(selected), path.dirname(artifact))) unavailable('The session directory changed.')
      // Opening a historical log for writing can publish a migrated generation. A fresh preview
      // also covers that case without assuming that a changed revision contains the same history.
      checkConfirmedRevision(locked, target)
      await removeGenerations(selected, sessionId)
    } catch (error) {
      if (error.name === 'SessionAlreadyOwnedError') busy()
      throw error
    } finally {
      await handle?.close()
    }
    // POSIX DSH retains its lock inode; only remove an empty directory. Never unlink another writer's lock.
    try { await rmdir(path.dirname(artifact)) } catch (error) {
      if (!['ENOTEMPTY', 'ENOENT', 'EEXIST'].includes(error.code)) throw error
    }
  }
  if (await persistence.stat(sessionId) || sessions.get(sessionId)) unavailable('DSH still reports this session after deletion.')
  await clearSessionReferences(ctx, registry, target)
  // The optional search index reconciles removed persisted sessions before each public query.
  const search = ctx.get('sessionQuery')
  if (search) {
    try { await search.searchSessions({ query: sessionId, limit: 1 }) } catch (error) {
      if (error?.code !== 'SESSION_QUERY_SEARCH_DISABLED') throw error
    }
  }
}
