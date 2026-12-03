import { pendingThreadAction } from '../shared/thread-status.js'
import { isArchivedNode } from './board-tree.js'

// Storage IDs permit letters, digits, underscores and hyphens. A slash is an
// unambiguous separator, including when a root and its card have the same ID.
export const endpointKey = ({ cardId, nodeId }) => cardId + '/' + nodeId
export const pairKey = (a, b) => a < b ? a + '|' + b : b + '|' + a

// Resolve sibling names once. Descendants inherit the distinguished segment when
// their path is requested, even if that ancestor is folded or archived.
function markSameNames(siblings, labels) {
  if (siblings.length < 2) return
  const byTitle = new Map()
  for (const node of siblings) {
    if (!byTitle.has(node.title)) byTitle.set(node.title, [])
    byTitle.get(node.title).push(node)
  }
  for (const [title, peers] of byTitle) {
    if (peers.length < 2) continue
    const longest = peers.reduce((max, peer) => Math.max(max, peer.id.length), 0)
    let width = 4
    while (width < longest && new Set(peers.map(peer => peer.id.slice(-width))).size < peers.length) width++
    for (const peer of peers) {
      // Keep the distinguishing part visible when a long row title is ellipsized.
      let label = '[#' + peer.id.slice(-width) + '] ' + title
      while (byTitle.has(label)) label = '#' + label
      labels.set(peer, label)
    }
  }
}

/** Project the normalized outline into active graph endpoints. Archived nodes
 * may have active descendants. Keep their names in the path to those nodes. */
export function buildNetwork(cards, edges, folded, getTree) {
  const nodes = new Map()
  const cardsInOrder = cards.filter(card => card.status === 'active')
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id))
  const labels = new Map()
  markSameNames(cardsInOrder, labels)
  const boxes = cardsInOrder.map(card => {
    const { root } = getTree(card)
    const rows = []
    const stack = [{ node: root, parent: null, visibleAncestor: null, foldedInto: null }]
    while (stack.length) {
      const { node, parent, visibleAncestor, foldedInto } = stack.pop()
      const pending = pendingThreadAction(node.thread)
      const archived = isArchivedNode(node)
      const endpoint = { cardId: card.id, nodeId: node.id }
      const key = endpointKey(endpoint)
      const title = labels.get(node === root ? card : node) ?? node.title
      // parent retains the full path. visibleAncestor skips archived containers;
      // foldedInto tracks the displayed endpoint without changing either parent.
      const row = { key, endpoint, node, parent, visibleAncestor, title, depth: node.depth, archived,
        writable: card.status === 'active' && !card.pendingAction && !archived && !pending,
        representative: foldedInto || key, hasChildren: false }
      const included = node === root || !archived
      if (included) {
        nodes.set(key, row)
        if (visibleAncestor) visibleAncestor.hasChildren = true
        if (!foldedInto) rows.push(row)
      }
      const nextFold = foldedInto ?? (included && folded.has(key) ? key : null)
      markSameNames(node.children, labels)
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], parent: row, visibleAncestor: included ? row : visibleAncestor, foldedInto: nextFold })
      }
    }
    return { card, rows }
  })
  const links = []
  const pairs = new Map()
  for (const edge of edges || []) {
    if (edge.deleted) continue
    const a = nodes.get(endpointKey(edge.a)), b = nodes.get(endpointKey(edge.b))
    if (!a || !b || a.archived || b.archived) continue
    const left = nodes.get(a.representative), right = nodes.get(b.representative)
    const directed = edge.directed === true
    const link = { edge, a, b, start: left, end: right, directed }
    links.push(link)
    const pairId = pairKey(a.key, b.key)
    if (!pairs.has(pairId)) pairs.set(pairId, [])
    pairs.get(pairId).push(link)
  }
  return { nodes, boxes, links, pairs }
}

export function nodePath(row) {
  const path = []
  for (let ancestor = row; ancestor; ancestor = ancestor.parent) path.push(ancestor.title)
  return path.reverse().join(' › ')
}
