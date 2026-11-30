import { ERRORS } from '../shared/protocol.js'
import { BoardError } from './errors.js'

const phases = new Set(['allocating', 'binding', 'prompt', 'rejected'])
const key = /^[A-Za-z0-9_-]+$/u
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const requestedSessionId = new RegExp(`^session-${uuid}$`, 'u')
const promptRequestId = new RegExp(`^cardbench-${uuid}$`, 'u')
const nonempty = (value) => typeof value === 'string' && value.length > 0
const validKey = (value) => nonempty(value) && key.test(value)
const validOperation = (value) => validKey(value) && value.length <= 120

/** Internal, temporary intent. The prompt must survive a restart exactly as sent. */
export function validateDiscussionJournal(card) {
  const start = card.pendingDiscussion
  if (start !== undefined) {
    if (!start || !phases.has(start.phase) || !['idea', 'root', 'discussion'].includes(start.kind) ||
      !validOperation(start.operationId) || !validKey(start.nodeId) || !nonempty(start.workspaceId) ||
      !nonempty(start.title) || !nonempty(start.prompt) || start.prompt.length > 8000 ||
      !nonempty(start.requestId) || !promptRequestId.test(start.requestId)) {
      throw new TypeError('card.pendingDiscussion has an invalid identity, prompt or phase')
    }
    if (start.mode === 'create') {
      if (!nonempty(start.requestedSessionId) || !requestedSessionId.test(start.requestedSessionId) ||
        typeof start.exactIdChecked !== 'boolean' || start.parentSessionId !== undefined) {
        throw new TypeError('card.pendingDiscussion has an invalid create reservation')
      }
    } else if (start.mode !== 'fork' || !nonempty(start.parentSessionId) || start.requestedSessionId !== undefined) {
      throw new TypeError('card.pendingDiscussion has an invalid fork source')
    }
    if ((start.kind === 'root') !== (start.nodeId === card.id) || (start.kind === 'root' && start.mode !== 'create') ||
      (start.parentThreadId !== undefined && !validKey(start.parentThreadId)) ||
      (start.needsAttachment !== undefined && typeof start.needsAttachment !== 'boolean') ||
      (start.needsCheckpoint !== undefined && (start.needsCheckpoint !== true || start.phase !== 'binding')) ||
      (start.phase === 'allocating' ? start.sessionId !== undefined : !nonempty(start.sessionId))) {
      throw new TypeError('card.pendingDiscussion has an invalid node or session binding')
    }
  }
  if (card.dismissedDiscussionIds !== undefined && (!Array.isArray(card.dismissedDiscussionIds) ||
    card.dismissedDiscussionIds.some((id) => !validOperation(id)))) {
    throw new TypeError('card.dismissedDiscussionIds is invalid')
  }
}

/** Return recovery controls to consumers, keeping prompt text and native request IDs private. */
export function publicCard(card) {
  if (!card || (!card.pendingDiscussion && !card.dismissedDiscussionIds)) return card
  const { pendingDiscussion, dismissedDiscussionIds, ...view } = card
  if (pendingDiscussion) {
    const { operationId, nodeId, mode, phase, sessionId } = pendingDiscussion
    view.pendingDiscussion = { operationId, nodeId, mode, phase, ...(sessionId ? { sessionId } : {}) }
  }
  return view
}

export function publicBoardResult(result) {
  if (result?.card) return { ...result, card: publicCard(result.card) }
  if (Array.isArray(result?.cards)) return { ...result, cards: result.cards.map(publicCard) }
  return result
}

/** Save the transition in the same card record as archive state, preserving concurrent card edits. */
export function saveDiscussion(cards, cardId, start, dismissedId) {
  return cards.update(cardId, (current) => {
    const card = { ...current, rev: current.rev + 1 }
    if (start) card.pendingDiscussion = start
    else delete card.pendingDiscussion
    if (dismissedId) card.dismissedDiscussionIds = [...(card.dismissedDiscussionIds ?? []), dismissedId]
    return card
  })
}

export function recoveryRequired(card, message) {
  return new BoardError(409, ERRORS.discussionRecovery, { card: publicCard(card), message })
}
