import { ERRORS } from '../shared/protocol.js'
import { BoardError, checkRevision } from './errors.js'
import { publicCard } from './discussion-journal.js'

// Write the intent before calling the host. After an interrupted write the
// next request can reconcile the session against DSH's durable archive set.
async function syncNativeSession(ctx, sessionId, action, owned, setOwned) {
  if (action === 'restore' && !owned) return
  const controller = ctx.get('workspaceController')
  if (!controller) throw new Error('DSH workspace controller is unavailable')

  if (action === 'restore') {
    try {
      await controller.unarchiveSession({ sessionId })
    } catch (error) {
      if (error?.code !== 'session/not-found') throw error
    }
    await setOwned(false)
    return
  }

  const registry = ctx.get('workspaceRegistry')
  if (!Array.isArray(registry?.archivedSessionIds)) throw new Error('DSH session archive state is unavailable')
  if (registry.archivedSessionIds.includes(sessionId)) return
  if (!owned) {
    await setOwned(true)
    if (registry.archivedSessionIds.includes(sessionId)) {
      // Another DSH surface archived it while we were saving the intent.
      await setOwned(false)
      return
    }
  }
  try {
    await controller.archiveSession({ sessionId })
  } catch (error) {
    if (error?.code === 'workspace/session-active' || error?.code === 'session/not-found' ||
      !registry.archivedSessionIds.includes(sessionId)) {
      await setOwned(false)
    }
    if (error?.code !== 'session/not-found') throw error
  }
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

/** An explicit restore from the DSH archive only changes the native session. */
export async function restoreExternalSession(ctx, card, thread) {
  const { sessionId } = thread
  if (!sessionId) throw new BoardError(400, ERRORS.invalid, { message: 'This node has no linked session.' })
  if (thread.archivedAt || thread.nativeArchivedAt || card.archiveOwnedSessionIds?.includes(sessionId)) {
    throw new BoardError(409, ERRORS.sessionSync, { message: 'Restore the archived card or node first.' })
  }
  const controller = ctx.get('workspaceController')
  if (!controller?.unarchiveSession) {
    throw new BoardError(503, ERRORS.sessionSync, { message: 'The DSH workspace controller is unavailable.' })
  }
  try {
    // DSH makes this operation idempotent if another window has already restored it.
    await controller.unarchiveSession({ sessionId })
  } catch (error) {
    if (error?.code === 'session/not-found') {
      throw new BoardError(404, ERRORS.sessionMissing, { message: 'The linked DSH session could not be found.' })
    }
    throw new BoardError(502, ERRORS.sessionSync, { failedThreads: [sessionFailure(thread, error)] })
  }
}

/** Synchronize just this node. A draft or an externally owned archive needs only the local update. */
export async function syncThreadStatus(ctx, threads, thread, action) {
  if (thread.sessionId) {
    try {
      await syncNativeSession(ctx, thread.sessionId, action, Boolean(thread.nativeArchivedAt),
        owned => setThreadOwner(threads, thread.id, owned))
    } catch (error) {
      throw new BoardError(409, ERRORS.sessionSync, {
        thread: threads.get(thread.id), failedThreads: [sessionFailure(thread, error)],
        message: `Could not ${action} the linked session: ${error.message}`,
      })
    }
  }
  const current = threads.get(thread.id)
  const archived = action === 'archive'
  if (Boolean(current.archivedAt) === archived) return current
  return threads.update(thread.id, row => ({
    ...row, archivedAt: archived ? new Date().toISOString() : null, rev: row.rev + 1,
  }))
}

async function syncCardSession(ctx, cards, threads, cardId, thread, action) {
  const sessionId = thread.sessionId
  const ownedByCard = Boolean(cards.get(cardId).archiveOwnedSessionIds?.includes(sessionId))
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
  if (thread.archivedAt || thread.nativeArchivedAt) {
    // v0.0.6 could claim a locally archived discussion when tearing off the
    // card. Transfer that claim before releasing it, so a crash can be retried.
    if (ownedByCard) {
      await setThreadOwner(threads, thread.id, true)
      await setCardOwner(false)
    }
    if (action === 'archive') await syncThreadStatus(ctx, threads, threads.get(thread.id), action)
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
    : linked.filter((thread) => stored.archiveOwnedSessionIds?.includes(thread.sessionId))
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
