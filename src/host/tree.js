import { ERRORS } from '../shared/protocol.js'
import { pendingThreadAction } from '../shared/thread-status.js'
import { BoardError, invalid } from './errors.js'
import { normalizeThreadTitle, requireId, requireNewId } from './records.js'

/** Discussion and node operations need an active card outside an archive transition. */
export function writableCard(cards, id) {
  const card = cards.get(id)
  if (!card) throw new BoardError(404, ERRORS.notFound)
  if (card.status !== 'active' || card.pendingAction) {
    throw new BoardError(400, ERRORS.invalid, { card, message: 'This card is archived or has an archive operation in progress.' })
  }
  return card
}

/**
 * Walk direct logical parents, newest descendant first. A legacy top-level
 * discussion has an implicit card parent. The root can exist without a row.
 */
export function nodeLineage(threads, card, id) {
  const chain = []
  const visited = new Set()
  let legacyParents
  while (id !== card.id) {
    if (visited.has(id)) invalid('node tree contains a cycle')
    visited.add(id)
    const node = threads.get(id)
    if (!node) throw new BoardError(404, ERRORS.notFound, { message: 'node or parent was not found' })
    if (node.cardId !== card.id) invalid('node belongs to another card')
    chain.push(node)
    let parentId = node.parentThreadId
    if (node.kind === 'discussion' && parentId === undefined && node.parentSessionId) {
      // Some older records only identify their parent by native session.
      legacyParents ??= new Map([...threads.entries()]
        .filter(([, row]) => row.cardId === card.id && row.sessionId)
        .map(([, row]) => [row.sessionId, row.id]))
      parentId = legacyParents.get(node.parentSessionId)
    }
    id = parentId ?? card.id
  }
  const root = threads.get(card.id)
  if (root && (root.kind !== 'root' || root.cardId !== card.id || root.parentThreadId !== undefined)) {
    invalid('invalid card-root session binding')
  }
  chain.push(root ?? { kind: 'root', id: card.id, cardId: card.id, title: card.title, sessionId: null })
  return chain
}

/** Save one child node with a client-issued id; a retry returns its existing binding. */
export async function addIdea(cards, threads, cardId, nodeId, input) {
  const card = writableCard(cards, cardId)
  const title = normalizeThreadTitle(input.title)
  const parentId = input.parentThreadId === undefined ? cardId : requireId(input.parentThreadId, 'parentThreadId is malformed')
  if (cards.get(nodeId)) invalid('a card ID cannot be reused as a node ID')
  if (parentId === nodeId) invalid('a node cannot be its own parent')
  const existing = threads.get(nodeId)
  if (existing) {
    if (existing.kind === 'idea' && existing.cardId === cardId && existing.parentThreadId === parentId &&
      (existing.createdTitle ?? existing.title) === title) return existing
    invalid('node ID already in use')
  }
  requireNewId(nodeId, 'nodeId')
  // The JSON backend uses one filename per key. Preserve exact legacy IDs
  // for reads and retries, but reserve every new spelling across both tables.
  const folded = nodeId.toLowerCase()
  for (const table of [cards, threads]) {
    for (const [key] of table.entries()) {
      if (key.toLowerCase() === folded) invalid('node ID already in use with different casing')
    }
  }
  const parents = nodeLineage(threads, card, parentId)
  if (parents[0].archivedAt || pendingThreadAction(parents[0])) invalid('restore the archived parent before adding a node')
  const node = {
    id: nodeId, cardId, kind: 'idea', title, parentThreadId: parentId,
    sessionId: null, createdAt: new Date().toISOString(), archivedAt: null, rev: 1,
  }
  await threads.put(nodeId, node)
  return node
}
