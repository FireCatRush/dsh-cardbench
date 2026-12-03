import { pendingThreadAction } from '../shared/thread-status.js'
import { buildNodeTree } from '../shared/node-tree.js'
import { isArchivedNode } from './board-tree.js'

// Storage IDs permit letters, digits, underscores and hyphens. A slash is an
// unambiguous separator, including when a root and its card have the same ID.
export const endpointKey = ({ cardId, nodeId }) => cardId + '/' + nodeId
export const rowHeight = 44
export const headerHeight = 48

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
export function buildNetwork(cards, threads, edges, folded, getTree) {
  if (!getTree) {
    const byCard = new Map()
    for (const thread of threads) {
      if (!byCard.has(thread.cardId)) byCard.set(thread.cardId, [])
      byCard.get(thread.cardId).push(thread)
    }
    getTree = card => buildNodeTree(card, byCard.get(card.id) || [])
  }
  const nodes = new Map()
  const cardsInOrder = cards.filter(card => card.status === 'active' || card.pendingAction)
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
      const row = { key, endpoint, node, parent, visibleAncestor, title, depth: node.depth, index: rows.length, archived,
        writable: card.status === 'active' && !card.pendingAction && !archived && !pending,
        representative: foldedInto || key, hiddenIn: 0, hiddenOut: 0, hiddenUndirected: 0, hiddenInside: 0, connections: [], hasChildren: false }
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
  const wires = new Map()
  const pairKey = (a, b) => a.key < b.key ? a.key + '|' + b.key : b.key + '|' + a.key
  for (const edge of edges || []) {
    if (edge.deleted) continue
    const a = nodes.get(endpointKey(edge.a)), b = nodes.get(endpointKey(edge.b))
    if (!a || !b || a.archived || b.archived) continue
    const left = nodes.get(a.representative), right = nodes.get(b.representative)
    const directed = edge.directed === true
    const link = { edge, a, b, start: left, end: right, directed }
    links.push(link)
    const pairId = pairKey(a, b)
    if (!pairs.has(pairId)) pairs.set(pairId, { key: pairId, a, b, links: [] })
    pairs.get(pairId).links.push(link)
    left.connections.push(link)
    if (left !== right) right.connections.push(link)
    if (left === right) {
      left.hiddenInside++
      continue
    }
    if (left !== a) left[directed ? 'hiddenOut' : 'hiddenUndirected']++
    if (right !== b) right[directed ? 'hiddenIn' : 'hiddenUndirected']++
    // Keep stored endpoints and revisions separate from the single visible
    // stroke between ports, including when multiple children share a proxy.
    const key = pairKey(left, right)
    let wire = wires.get(key)
    if (!wire) {
      wire = { key, start: left, end: right, arrowStart: false, arrowEnd: false, proxy: false, links: [] }
      wires.set(key, wire)
    }
    wire.links.push(link)
    if (directed) wire[right === wire.end ? 'arrowEnd' : 'arrowStart'] = true
    if (left !== a || right !== b) wire.proxy = true
  }
  return { nodes, boxes, links, pairs, wires }
}

export function nodePath(row) {
  const path = []
  for (let ancestor = row; ancestor; ancestor = ancestor.parent) path.push(ancestor.title)
  return path.reverse().join(' › ')
}

// Per-client layout, independent of card revisions, session IDs and board order.
export function layoutNetwork(boxes, width, positions) {
  const narrow = width < 600
  const gutter = narrow ? 56 : 44
  const boxWidth = Math.min(238, Math.max(120, narrow ? width - gutter - 26 : width * .36))
  const range = Math.max(0, width - 2 * gutter - boxWidth)
  const bottoms = [22, narrow ? 22 : 56]
  const result = new Map()
  for (const [i, { card, rows }] of boxes.entries()) {
    const col = narrow ? 0 : i % 2
    const initial = { x: gutter + (col ? range : 0), y: bottoms[col] }
    const saved = positions.get((narrow ? 'n/' : 'w/') + card.id)
    const x = saved ? Math.min(gutter + range, Math.max(gutter, saved.x)) : initial.x
    const y = saved ? Math.max(16, saved.y) : initial.y
    const height = headerHeight + (rows.length - 1) * rowHeight
    result.set(card.id, { x, y, width: boxWidth, height, left: narrow || col === 1 })
    bottoms[col] = Math.max(bottoms[col], y + height + 48)
  }
  return { boxes: result, narrow, gutter, maxX: gutter + range }
}

export function portPoint(row, layout) {
  const box = layout.boxes.get(row.endpoint.cardId)
  return { x: box.x + (box.left ? 0 : box.width),
    y: box.y + (row.index ? headerHeight + (row.index - .5) * rowHeight : headerHeight / 2),
    side: box.left ? -1 : 1 }
}

export { wireRoute } from './network-routing.js'
