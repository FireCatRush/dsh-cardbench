import { ERRORS } from '../shared/protocol.js'
import { BoardError } from './errors.js'
import { recoveryRequired, saveDiscussion } from './discussion-journal.js'

export function isSessionArchived(ctx, sessionId) {
  return Boolean(sessionId && ctx.get?.('workspaceRegistry')?.archivedSessionIds?.includes(sessionId))
}

/** Update the native title when its optional service is available. */
export async function renameNativeSession(ctx, sessionId, title) {
  try {
    await ctx.get('sessionController')?.rename({ sessionId, title })
  } catch (error) {
    try { ctx.logger.warn(`cardbench: session rename failed: ${String(error?.message ?? error)}`) } catch { /* logging only */ }
  }
}

function matchingThread(threads, card, start) {
  const existing = threads.get(start.nodeId)
  if (existing && (existing.cardId !== card.id || existing.kind !== start.kind ||
    (existing.sessionId && (existing.sessionId !== start.sessionId || existing.operationId !== start.operationId)))) {
    throw recoveryRequired(card, 'The saved node has a different binding. Its session was preserved.')
  }
  return existing
}

async function bindThread(threads, card, start) {
  const existing = matchingThread(threads, card, start)
  if (existing?.sessionId) return existing
  const binding = {
    sessionId: start.sessionId, operationId: start.operationId,
    ...(start.parentSessionId ? { parentSessionId: start.parentSessionId } : {}),
  }
  if (start.kind === 'idea' || (start.kind === 'root' && existing)) {
    if (!existing) throw recoveryRequired(card, 'The original node could not be found.')
    return threads.update(existing.id, current => ({ ...current, ...binding, rev: current.rev + 1 }))
  }
  const thread = {
    id: start.nodeId, kind: start.kind, cardId: card.id, title: start.title,
    createdAt: new Date().toISOString(), archivedAt: null, nativeArchivedAt: null, rev: 1,
    ...(start.parentThreadId ? { parentThreadId: start.parentThreadId } : {}), ...binding,
  }
  await threads.put(thread.id, thread)
  return thread
}

async function allocateSession(sessions, cards, card, start) {
  try {
    const created = start.mode === 'fork'
      ? await sessions.fork({ sessionId: start.parentSessionId })
      : await sessions.create({ workspaceId: start.workspaceId, sessionId: start.requestedSessionId })
    if (typeof created?.sessionId === 'string' && created.sessionId.length) return { sessionId: created.sessionId }
  } catch (error) {
    // Both supported controllers report the newly created identity on attachment failure.
    if (error?.code === 'session/workspace-attach-failed' && error.details?.workspaceId === start.workspaceId &&
      typeof error.details.sessionId === 'string' && error.details.sessionId.length) {
      return { sessionId: error.details.sessionId, needsAttachment: true }
    }
    // These rc.5 and alpha errors precede allocation. A normal retry is safe.
    const refused = start.mode === 'fork'
      ? ['session/fork-unavailable', 'session/migration-required', 'session/not-found'].includes(error?.code)
      : error?.code === 'workspace/not-found'
    if (refused) {
      const cleared = await saveDiscussion(cards, card.id, null)
      throw new BoardError(502, start.mode === 'fork' ? 'fork_failed' : ERRORS.discuss, {
        card: cleared, message: String(error.message ?? error),
      })
    }
  }
  throw recoveryRequired(card, 'DSH did not confirm session creation. Check the saved start before trying again.')
}

/** An observed absence makes a later exact-ID lookup distinguishable from a reused native session. */
export async function checkProposedId(sessions, sessionId) {
  try {
    if (typeof sessions.events !== 'function') return false
    await sessions.events({ address: { kind: 'session', sessionId }, maxMessages: 1 }, AbortSignal.timeout(10000))
  } catch (error) {
    return error?.code === 'session/not-found'
  }
  throw new BoardError(409, ERRORS.discuss, { message: 'The proposed native session ID already exists. Retry to obtain a fresh ID.' })
}

async function findAllocatedSession(sessions, start) {
  if (start.mode === 'create' && start.exactIdChecked) {
    try {
      // This is a server-generated, high-entropy identity persisted *before* create.
      // Never guess a fork identity or call create again when its receipt was lost.
      const page = await sessions.events({ address: { kind: 'session', sessionId: start.requestedSessionId }, maxMessages: 1 }, AbortSignal.timeout(10000))
      if (Number.isSafeInteger(page?.cursor) && Array.isArray(page.records)) {
        return { sessionId: start.requestedSessionId, needsAttachment: true }
      }
    } catch { /* Unavailable or missing is not proof that creation failed. */ }
  }
  return null
}

/** Public DSH durability barrier scoped to this live session, including an empty native session. */
async function checkpoint(ctx, sessionId) {
  const store = ctx.get('sessions')
  const live = store?.get(sessionId)
  if (!live || !ctx.get('sessionPersistence') || !await store.flush(live)) {
    throw new Error('DSH could not confirm session persistence')
  }
}

async function verifyCheckpoint(ctx, cards, card, start, action) {
  if (ctx.get('sessions')?.get(start.sessionId)) {
    await checkpoint(ctx, start.sessionId)
  } else {
    // After a restart, a cold read proves that a log actually reached the medium.
    try {
      await ctx.get('sessionController').events({
        address: { kind: 'session', sessionId: start.sessionId }, maxMessages: 1,
      }, AbortSignal.timeout(10000))
    } catch (error) {
      if (error?.code === 'session/not-found' && action === 'dismiss') {
        return saveDiscussion(cards, card.id, null, start.operationId)
      }
      throw recoveryRequired(card, 'DSH could not confirm the allocated session on disk. Check the workspace before dismissing this attempt.')
    }
  }
  const { needsCheckpoint, ...confirmed } = start
  return saveDiscussion(cards, card.id, confirmed)
}

/** Advance a persisted start. Only the original invocation may call native create/fork. */
export async function advanceDiscussion(ctx, cards, threads, card, action) {
  let start = card.pendingDiscussion
  const sessions = ctx.get('sessionController')
  if (action !== 'dismiss' && !sessions) throw recoveryRequired(card, 'The DSH session service is unavailable.')
  if (start.phase === 'allocating') {
    if (action === 'start' && start.mode === 'fork' && isSessionArchived(ctx, start.parentSessionId)) {
      // The source can be archived while the workspace and the start journal are being saved.
      // No native allocation has been requested, so this reservation can be cleared.
      const cleared = await saveDiscussion(cards, card.id, null)
      throw new BoardError(400, ERRORS.invalid, { card: cleared, message: 'Restore the archived session before starting a discussion.' })
    }
    const identity = action === 'start' ? await allocateSession(sessions, cards, card, start)
      : await findAllocatedSession(sessions, start)
    if (!identity) {
      if (action === 'dismiss') return { card: await saveDiscussion(cards, card.id, null, start.operationId) }
      throw recoveryRequired(card, 'The native session cannot be identified automatically. Inspect the workspace and dismiss this attempt after handling any unlinked session.')
    }
    if (action === 'start') {
      try {
        await checkpoint(ctx, identity.sessionId)
      } catch {
        // Keep the reported identity even when DSH cannot materialize its blank log.
        const known = await saveDiscussion(cards, card.id, { ...start, phase: 'binding', ...identity, needsCheckpoint: true })
        throw recoveryRequired(known, 'The allocated session has no confirmed durability checkpoint.')
      }
    }
    start = { ...start, phase: 'binding', ...identity }
    card = await saveDiscussion(cards, card.id, start)
  }

  if (start.needsCheckpoint) {
    card = await verifyCheckpoint(ctx, cards, card, start, action)
    start = card.pendingDiscussion
    if (!start) return { card }
  }
  const thread = await bindThread(threads, card, start)
  const sessionId = thread.sessionId
  // Both resume and dismiss retain a known binding. Finish any outstanding
  // workspace attachment before clearing the only durable record that can repair it.
  if (start.phase === 'binding' && start.needsAttachment) {
    const workspace = ctx.get('workspaceRegistry')?.get?.(start.workspaceId)
    if (!workspace) throw recoveryRequired(card, 'The original DSH workspace is unavailable.')
    if (!workspace.sessionIds.includes(sessionId)) await workspace.attachSession(sessionId)
  }
  if (action === 'dismiss' || thread.startDismissed) {
    // Keep the terminal outcome on its binding so promotion and permanent deletion
    // carry it with the node. A crash before clearing the card cannot resend its prompt.
    const saved = thread.startDismissed ? thread : await threads.update(thread.id, row => ({
      ...row, startDismissed: true, rev: row.rev + 1,
    }))
    const cleared = await saveDiscussion(cards, card.id, null)
    if (action !== 'dismiss') throw recoveryRequired(cleared, 'This start was dismissed. Refresh the card.')
    return { card: cleared, thread: saved, sessionId }
  }
  if (start.phase === 'binding') await renameNativeSession(ctx, sessionId, thread.title)
  if (start.phase !== 'prompt') {
    start = { ...start, phase: 'prompt' }
    card = await saveDiscussion(cards, card.id, start)
  }
  try {
    await sessions.prompt({
      requestId: start.requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: start.prompt }],
    }, AbortSignal.timeout(30000))
  } catch (error) {
    // Unknown delivery stays 'prompt'. Explicit resume uses the original rc.5
    // requestId, which DSH deduplicates from its durable session/inbox events.
    if (['session/agent-busy', 'session/attachment-invalid', 'session/model-unavailable',
      'session/not-found', 'gateway/bad-request'].includes(error?.code)) {
      card = await saveDiscussion(cards, card.id, { ...start, phase: 'rejected' })
    }
    throw new BoardError(502, ERRORS.prompt, { card, thread, sessionId, message: String(error?.message ?? error) })
  }
  // Prompt acknowledges inbox admission. Only clear our journal after its
  // receipt can survive a restart and participate in DSH's requestId dedup.
  await checkpoint(ctx, sessionId)
  return { card: await saveDiscussion(cards, card.id, null), thread, sessionId }
}
