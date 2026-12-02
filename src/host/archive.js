import { AsyncLocalStorage } from 'node:async_hooks'
import { ERRORS } from '../shared/protocol.js'
import { pendingThreadAction } from '../shared/thread-status.js'
import { BoardError, checkRevision } from './errors.js'
import { publicCard } from './discussion-journal.js'

// Filter public events inside the native registry's write queue to this call.
// An identical concurrent request has its own async context.
async function withNativeEvent(ctx, name, sessionId, listener, operation) {
  const call = new AsyncLocalStorage()
  const stop = ctx.on?.(name, event => {
    if (event.sessionId === sessionId && call.getStore() === true) return listener()
  })
  try {
    await call.run(true, operation)
  } finally {
    stop?.()
    call.disable()
  }
}

async function syncNativeSession(ctx, sessionId, action, owned, setOwned) {
  if (action === 'restore' && !owned) return
  const registry = ctx.get('workspaceRegistry')
  if (action === 'restore' && (!ctx.on ||
    (Array.isArray(registry?.archivedSessionIds) && !registry.archivedSessionIds.includes(sessionId)))) {
    await setOwned(false)
    return
  }
  const controller = ctx.get('workspaceController')
  if (!controller) throw new Error('DSH workspace controller is unavailable')

  if (action === 'restore') {
    let released = false
    let releaseError
    try {
      // DSH awaits admission before committing unarchive. If this write is
      // refused, the original archive and its claim remain available for retry.
      await withNativeEvent(ctx, 'workspace/session-unarchiving', sessionId, async () => {
        try {
          await setOwned(false)
        } catch (error) {
          releaseError = error
          throw error
        }
        released = true
      }, () => controller.unarchiveSession({ sessionId }))
    } catch (error) {
      if (releaseError) throw releaseError // Cordis aggregates listener errors.
      if (error?.code !== 'session/not-found') throw error
    }
    // A missing or already active session has no transition event.
    if (!released) await setOwned(false)
    return
  }

  if (!Array.isArray(registry?.archivedSessionIds)) throw new Error('DSH session archive state is unavailable')
  if (registry.archivedSessionIds.includes(sessionId)) return
  // An active session is no longer covered by a previous archive claim.
  if (owned) await setOwned(false)
  let changed = false
  try {
    // Both rc.5 and alpha emit this after a durable archive, never on an idempotent no-op.
    await withNativeEvent(ctx, 'workspace/session-archived', sessionId, () => {
      changed = true
    }, () => controller.archiveSession({ sessionId }))
  } catch (error) {
    if (error?.code !== 'session/not-found') throw error
  }
  // A crash before this write leaves the native archive available for explicit
  // restoration. Seeing the id in the archive set on retry cannot prove who wrote it.
  if (changed) await setOwned(true)
}

function setThreadOwner(threads, threadId, owned) {
  return threads.update(threadId, current => {
    if (Boolean(current.nativeArchivedAt) === owned) return current
    return { ...current, nativeArchivedAt: owned ? new Date().toISOString() : null, rev: current.rev + 1 }
  })
}

function sessionFailure(thread, error) {
  return {
    id: thread.id, title: thread.title, sessionId: thread.sessionId,
    code: error?.code ?? ERRORS.sessionSync, message: String(error?.message ?? error),
  }
}

/** The native-only action in an older panel can also undo an interrupted node archive. */
export async function restoreExternalSession(ctx, card, threads, thread) {
  const { sessionId } = thread
  if (!sessionId) throw new BoardError(400, ERRORS.invalid, { message: 'This node has no linked session.' })
  if (card.archiveOwnedSessionIds?.includes(sessionId)) {
    throw new BoardError(409, ERRORS.sessionSync, { message: 'Restore the archived card or node first.' })
  }
  const pending = pendingThreadAction(thread)
  if (thread.archivedAt && !pending) throw new BoardError(409, ERRORS.sessionSync, { message: 'Restore the archived node first.' })
  const restored = pending ? await syncThreadStatus(ctx, threads, thread, 'restore') : undefined
  if (restored && thread.nativeArchivedAt) return restored
  // Without registered ownership, undoing the node alone leaves the native archive intact.
  // This older action explicitly requested the native restore as well.
  const controller = ctx.get('workspaceController')
  if (!controller?.unarchiveSession) {
    throw new BoardError(503, ERRORS.sessionSync, { thread: restored, message: 'The DSH workspace controller is unavailable.' })
  }
  try {
    // DSH makes this operation idempotent if another window has already restored it.
    await controller.unarchiveSession({ sessionId })
  } catch (error) {
    if (error?.code === 'session/not-found') {
      throw new BoardError(404, ERRORS.sessionMissing, { thread: restored, message: 'The linked DSH session could not be found.' })
    }
    throw new BoardError(502, ERRORS.sessionSync, { thread: restored, failedThreads: [sessionFailure(thread, error)] })
  }
  return restored
}

/** Synchronize just this node. A draft or an externally owned archive needs only the local update. */
export async function syncThreadStatus(ctx, threads, thread, action) {
  const archived = action === 'archive'
  try {
    if (thread.sessionId) {
      // Persist the direction before changing DSH. Reversing an unfinished operation uses
      // the same ownership record; a stale window must first read the new revision.
      if (thread.pendingAction !== action && (pendingThreadAction(thread) || Boolean(thread.archivedAt) !== archived)) {
        await threads.update(thread.id, row => ({ ...row, pendingAction: action, rev: row.rev + 1 }))
      }
      await syncNativeSession(ctx, thread.sessionId, action, Boolean(thread.nativeArchivedAt),
        owned => setThreadOwner(threads, thread.id, owned))
    }
    const current = threads.get(thread.id)
    if (!current.pendingAction && Boolean(current.archivedAt) === archived) return current
    return await threads.update(thread.id, row => {
      const next = { ...row, archivedAt: archived ? row.archivedAt || new Date().toISOString() : null, rev: row.rev + 1 }
      delete next.pendingAction
      return next
    })
  } catch (error) {
    throw new BoardError(409, ERRORS.sessionSync, {
      thread: threads.get(thread.id), failedThreads: [sessionFailure(thread, error)],
      message: `Could not ${action} the node: ${error.message}`,
    })
  }
}

async function syncCardSession(ctx, cards, threads, cardId, thread, action) {
  const sessionId = thread.sessionId
  let ownedByCard = Boolean(cards.get(cardId).archiveOwnedSessionIds?.includes(sessionId))
  function setCardOwner(owned) {
    return cards.update(cardId, card => {
      const ids = card.archiveOwnedSessionIds ?? []
      if (ids.includes(sessionId) === owned) return card
      return {
        ...card, rev: card.rev + 1,
        archiveOwnedSessionIds: owned ? [...ids, sessionId] : ids.filter(id => id !== sessionId),
      }
    })
  }
  const pending = pendingThreadAction(thread)
  // Older cards could claim an individually archived session. Transfer ownership before
  // removing the card's claim, including when a pending node restore needs that claim.
  if (ownedByCard && (thread.archivedAt || thread.nativeArchivedAt || pending === 'archive')) {
    await setThreadOwner(threads, thread.id, true)
    await setCardOwner(false)
    ownedByCard = false
  }
  if (pending) thread = await syncThreadStatus(ctx, threads, threads.get(thread.id), pending)
  if (thread.archivedAt) {
    if (action === 'archive' && !pending) await syncThreadStatus(ctx, threads, threads.get(thread.id), action)
    return
  }
  await syncNativeSession(ctx, sessionId, action, ownedByCard, setCardOwner)
}

/** Apply or retry an archive transition while holding the board's lock for this card. */
export async function syncCardStatus(ctx, cards, threads, id, ifRev, action) {
  const stored = cards.get(id)
  if (!stored) return { ok: false, error: ERRORS.notFound, message: `Card not found: ${id}` }
  if (stored.pendingDiscussion) {
    return { ok: false, error: ERRORS.discussionRecovery, card: publicCard(stored), message: 'Resolve the unfinished discussion before archiving this card.' }
  }
  const status = action === 'archive' ? 'archived' : 'active'
  const linked = [...threads.entries()].map(([, thread]) => thread)
    .filter((thread) => thread.cardId === id && thread.sessionId)
  const targets = action === 'archive' ? linked
    : linked.filter((thread) => stored.archiveOwnedSessionIds?.includes(thread.sessionId) || pendingThreadAction(thread))
  const card = await cards.update(id, (current) => {
    checkRevision(current, ifRev, 'card')
    if (current.pendingAction || current.status === status) return current
    return {
      ...current,
      ...(targets.length ? { pendingAction: action } : { status }),
      rev: current.rev + 1,
      updatedAt: new Date().toISOString(),
    }
  })
  if (!card.pendingAction) return { ok: true, card }
  if (card.pendingAction !== action) {
    return {
      ok: false, error: ERRORS.sessionSync, card, failedThreads: [],
      message: `The card has an unfinished ${card.pendingAction} operation. Retry it with revision ${card.rev}.`,
    }
  }

  const failedThreads = []
  for (const thread of targets) {
    try {
      await syncCardSession(ctx, cards, threads, id, thread, action)
    } catch (error) {
      failedThreads.push(error.details?.failedThreads?.[0] ?? sessionFailure(thread, error))
    }
  }
  if (failedThreads.length) {
    const latest = cards.get(id)
    const details = failedThreads.map((thread) => `${thread.title} (${thread.code}): ${thread.message}`).join('\n')
    return {
      ok: false, error: ERRORS.sessionSync, card: latest, failedThreads,
      message: `Could not ${action} all discussions. Retry with revision ${latest.rev}.\n${details}`,
    }
  }
  const finished = await cards.update(id, (current) => {
    const next = { ...current, status, rev: current.rev + 1, updatedAt: new Date().toISOString() }
    delete next.pendingAction
    if (!next.archiveOwnedSessionIds?.length || action === 'restore') delete next.archiveOwnedSessionIds
    return next
  })
  return { ok: true, card: finished }
}
