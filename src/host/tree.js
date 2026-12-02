import { ERRORS } from '../shared/protocol.js'
import { buildNodeTree, nodePath } from '../shared/node-tree.js'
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

/** Return the persisted bindings for a valid write path, from the selected node to its card. */
export function nodeLineage(threads, card, id) {
  const binding = threads.get(card.id)
  if (binding && binding.cardId !== card.id) invalid('invalid card-root session binding')
  const records = new Map()
  if (binding) records.set(binding.id, binding)
  // Current nodes have direct table keys. Only an old fork naming its parent by session
  // needs the wider index. The model still resolves and validates both forms identically.
  let row = threads.get(id)
  while (row && !records.has(row.id)) {
    if (row.cardId !== card.id) invalid('node belongs to another card')
    records.set(row.id, row)
    if (!row.parentThreadId && row.parentSessionId) {
      for (const [, candidate] of threads.entries()) {
        if (candidate.cardId === card.id) records.set(candidate.id, candidate)
      }
      break
    }
    row = row.parentThreadId ? threads.get(row.parentThreadId) : undefined
  }
  const node = buildNodeTree(card, records.values()).nodes.get(id)
  if (!node) throw new BoardError(404, ERRORS.notFound, { message: 'node or parent was not found' })
  return nodePath(node).reverse().map(ancestor => {
    if (ancestor.parentIssue === 'cycle') invalid('node tree contains a cycle')
    if (ancestor.parentIssue === 'ambiguousSession') invalid('the legacy parent session is shared by multiple nodes')
    if (ancestor.parentIssue === 'invalidRoot') invalid('invalid card-root session binding')
    if (ancestor.parentIssue === 'missing') {
      if (threads.get(ancestor.thread.parentThreadId)) invalid('node belongs to another card')
      throw new BoardError(404, ERRORS.notFound, { message: 'node or parent was not found' })
    }
    return ancestor.thread ?? { id: card.id, cardId: card.id, kind: 'root', title: card.title, sessionId: null }
  })
}

/** Both tables use exact IDs in memory and case-insensitive filenames on Windows. */
export function assertUnusedIdentity(cards, threads, id) {
  const folded = id.toLowerCase()
  for (const table of [cards, threads]) {
    const keys = table.keys?.() ?? Array.from(table.entries(), ([key]) => key)
    for (const key of keys) {
      if (key.toLowerCase() === folded) invalid('a card or node already uses this ID')
    }
  }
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
  assertUnusedIdentity(cards, threads, nodeId)
  const parents = nodeLineage(threads, card, parentId)
  if (parents[0].archivedAt || pendingThreadAction(parents[0])) invalid('restore the archived parent before adding a node')
  const node = {
    id: nodeId, cardId, kind: 'idea', title, parentThreadId: parentId,
    sessionId: null, createdAt: new Date().toISOString(), archivedAt: null, rev: 1,
  }
  await threads.put(nodeId, node)
  return node
}
