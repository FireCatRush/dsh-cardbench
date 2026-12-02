import { createHash } from 'node:crypto'
import { buildNodeTree, nodePath, walkSubtree } from '../shared/node-tree.js'
import { pendingThreadAction } from '../shared/thread-status.js'
import { edgeIdentity } from './directed-edges.js'
import { BoardError, invalid } from './errors.js'
import { inspectSessionDeletion } from './session-delete.js'
import { projectPathFor } from './discussions.js'

export const deletionHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const retiredNodeKey = id => deletionHash(['node', id.toLowerCase()])
export const retiredOperationKey = (cardId, operationId) => deletionHash(['discussion', cardId, operationId])
const rows = table => Array.from(table.entries(), ([, row]) => row)
const compare = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0

function promotedCard(card, node, component, projectPath) {
  const ownerIds = new Set(card.archiveOwnedSessionIds)
  const owned = [...component].map(n => n.thread?.sessionId).filter(id => id && ownerIds.has(id))
  return {
    id: node.id, title: node.title, body: '', kind: card.kind,
    ...(card.groupId === undefined ? {} : { groupId: card.groupId }),
    status: card.status,
    tags: [], order: card.order, createdAt: node.thread.createdAt, updatedAt: card.updatedAt,
    rev: node.thread.rev + 1, source: { actor: card.source.actor },
    projectPath, projectOwnerId: card.projectOwnerId ?? card.id,
    ...(owned.length ? { archiveOwnedSessionIds: [...new Set(owned)] } : {}),
  }
}

function promoteRoot(card, children, puts, removes, owners, projectPath) {
  for (const child of children) {
    const component = [...walkSubtree(child)]
    puts.cards.push(promotedCard(card, child, component, projectPath))
    for (const node of component) {
      owners.set(node.id, child.id)
      const row = node.thread
      if (node === child && !row.sessionId && !row.archivedAt) {
        // An active unbound root needs no separate row. An archived draft keeps
        // its local archive on the root binding so its active children stay usable.
        removes.threads.push(row.id)
      } else if (node === child) {
        const { parentThreadId, parentSessionId, createdTitle, ...binding } = row
        puts.threads.push({ ...binding, kind: 'root', cardId: child.id, rev: row.rev + 1 })
      } else {
        puts.threads.push({ ...row, cardId: child.id, parentThreadId: node.parent.id, rev: row.rev + 1 })
      }
    }
  }
}

/** A reference in another live or archived binding or a reserved start keeps its native session. */
export function retainedSessions(cards, threads, removed) {
  const retained = new Set()
  for (const [, row] of threads.entries()) {
    if (!removed.has(row.id) && row.sessionId) retained.add(row.sessionId)
  }
  for (const [, card] of cards.entries()) {
    const start = card.pendingDiscussion
    if (!start) continue
    for (const id of [start.sessionId, start.requestedSessionId, start.parentSessionId]) if (id) retained.add(id)
  }
  return retained
}

export async function buildDeletion(ctx, domain, { cardId, nodeId, mode }) {
  const cards = domain.table('cards'), threads = domain.table('threads')
  const card = cards.get(cardId)
  if (!card) throw new BoardError(404, 'not_found')
  const { root, nodes } = buildNodeTree(card, rows(threads))
  const node = nodes.get(nodeId)
  if (!node) throw new BoardError(404, 'not_found')
  const branch = [...walkSubtree(node)]
  const changedNodes = node === root || mode === 'subtree' ? branch : [node, ...node.children]
  if (card.pendingAction || card.pendingDiscussion || changedNodes.some(n => pendingThreadAction(n.thread))) {
    throw new BoardError(409, 'node_delete_pending', { message: 'Finish the pending discussion or archive operation first.' })
  }
  const targets = mode === 'subtree' ? branch : [node]
  const deletedNodeIds = targets.map(n => n.id).sort()
  const removed = new Set(deletedNodeIds)
  const puts = { cards: [], threads: [], edges: [] }
  const removes = { cards: [], threads: targets.filter(n => n.thread).map(n => n.id), edges: [], positions: [] }
  const retired = deletedNodeIds.map(retiredNodeKey)
  for (const n of targets) if (n.thread?.operationId) retired.push(retiredOperationKey(cardId, n.thread.operationId))
  const owners = new Map()
  const projectPath = card.projectPath ?? projectPathFor(card.projectOwnerId ?? card.id)
  const positions = []
  if (node === root) {
    removes.cards.push(cardId)
    for (const [key, row] of domain.table('positions').entries()) {
      if (row.id !== cardId) continue
      positions.push([key, row.rev])
      removes.positions.push(key)
    }
    if (mode === 'node') {
      for (const child of node.children) if (cards.get(child.id)) invalid('a promoted node would collide with an existing card')
      promoteRoot(card, node.children, puts, removes, owners, projectPath)
    }
  } else if (mode === 'node') {
    for (const child of node.children) {
      const row = { ...child.thread, parentThreadId: node.parent.id, rev: child.thread.rev + 1 }
      if (row.parentSessionId === node.thread?.sessionId) delete row.parentSessionId
      puts.threads.push(row)
    }
  }
  const affectedEdges = []
  let edgeCount = 0, rewiredEdgeCount = 0
  for (const [key, edge] of domain.table('edges').entries()) {
    const ends = [edge.a, edge.b]
    const touchesRemoved = ends.some(end => end.cardId === cardId && (node === root ? !owners.has(end.nodeId) : removed.has(end.nodeId)))
    const rewired = ends.some(end => end.cardId === cardId && owners.has(end.nodeId))
    if (!touchesRemoved && !rewired) continue
    affectedEdges.push(edge)
    removes.edges.push(key)
    if (touchesRemoved) {
      if (!edge.deleted) edgeCount++
    } else {
      const [source, target] = ends.map(end => end.cardId === cardId ? { ...end, cardId: owners.get(end.nodeId) } : end)
      puts.edges.push({ ...edgeIdentity(source, target, edge.directed), deleted: edge.deleted, rev: edge.rev + 1 })
      if (!edge.deleted) rewiredEdgeCount++
    }
  }
  const sessions = [...new Set(targets.map(n => n.thread?.sessionId).filter(Boolean))].sort()
  const retained = retainedSessions(cards, threads, removed)
  const native = []
  for (const id of sessions) {
    if (!retained.has(id)) native.push(await inspectSessionDeletion(ctx, id, projectPath))
  }
  if (node !== root) {
    const next = { ...card, rev: card.rev + 1 }
    if (next.archiveOwnedSessionIds) {
      const localSurvivors = new Set([...nodes.values()].filter(n => !removed.has(n.id)).map(n => n.thread?.sessionId))
      next.archiveOwnedSessionIds = next.archiveOwnedSessionIds.filter(id => localSurvivors.has(id))
      if (!next.archiveOwnedSessionIds.length) delete next.archiveOwnedSessionIds
    }
    puts.cards.push(next)
  }
  const path = nodePath(node)
  const token = deletionHash([cardId, nodeId, mode, card.rev, path.map(n => [n.id, n.title]),
    branch.map(n => [n.id, n.thread?.rev ?? 0, n.parent?.id ?? null]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
    affectedEdges.sort(compare).map(e => [e.id, e.rev]), native, sessions, positions])
  const view = { cardId, nodeId, mode, token, title: node.title, path: path.map(ancestor => ancestor.title), nodeCount: targets.length,
    directChildren: node.children.length, edgeCount, rewiredEdgeCount,
    sessionCount: native.filter(target => target.createdAt !== null).length,
    missingSessionCount: native.filter(target => target.createdAt === null).length,
    sharedSessionCount: sessions.length - native.length }
  const edgeCards = [...new Set(affectedEdges.flatMap(edge => [edge.a.cardId, edge.b.cardId]))]
  return { view, edgeFormat: 'mixed', puts, removes, native, retired, deletedNodeIds, promotedCardIds: [...new Set(owners.values())],
    edgeCards, sessions }
}
