import { ERRORS } from '../shared/protocol.js'
import { checkRevision } from './errors.js'
import { publicCard } from './discussion-journal.js'

// Write the intent before calling the host. After an interrupted write the
// next request can reconcile the session against DSH's durable archive set.
async function syncCardSession(ctx, cards, cardId, action, sessionId) {
  const controller = ctx.get('workspaceController')
  if (!controller) throw new Error('DSH workspace controller is unavailable')

  async function setOwned(owned) {
    await cards.update(cardId, (card) => {
      const ids = card.archiveOwnedSessionIds ?? []
      if (ids.includes(sessionId) === owned) return card
      return {
        ...card,
        archiveOwnedSessionIds: owned ? [...ids, sessionId] : ids.filter((id) => id !== sessionId),
        rev: card.rev + 1,
      }
    })
  }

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
  const owned = cards.get(cardId).archiveOwnedSessionIds?.includes(sessionId)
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
  for (const { id: threadId, title, sessionId } of targets) {
    try {
      await syncCardSession(ctx, cards, id, action, sessionId)
    } catch (error) {
      failedThreads.push({
        id: threadId, title, sessionId,
        code: error?.code ?? ERRORS.sessionSync,
        message: String(error?.message ?? error),
      })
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
