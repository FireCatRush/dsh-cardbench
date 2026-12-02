import { pendingThreadAction } from '../shared/thread-status.js'
import { buildNodeTree } from '../shared/node-tree.js'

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
export function buildNetwork(cards, threads, edges, folded) {
  const byCard = new Map()
  for (const thread of threads) {
    if (!byCard.has(thread.cardId)) byCard.set(thread.cardId, [])
    byCard.get(thread.cardId).push(thread)
  }
  const nodes = new Map()
  const cardsInOrder = cards.filter(card => card.status === 'active' || card.pendingAction)
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id))
  const labels = new Map()
  markSameNames(cardsInOrder, labels)
  const boxes = cardsInOrder.map(card => {
    const { root } = buildNodeTree(card, byCard.get(card.id) || [])
    const rows = []
    const stack = [{ node: root, parent: null, visibleParent: null }]
    while (stack.length) {
      const { node, parent, visibleParent } = stack.pop()
      const pending = pendingThreadAction(node.thread)
      const archived = Boolean(node.thread?.archivedAt) && !pending
      const endpoint = { cardId: card.id, nodeId: node.id }
      const key = endpointKey(endpoint)
      const title = labels.get(node === root ? card : node) ?? node.title
      const row = { key, endpoint, node, parent, title, depth: node.depth, index: rows.length, archived,
        writable: card.status === 'active' && !card.pendingAction && !archived && !pending,
        representative: visibleParent || key, hiddenIn: 0, hiddenOut: 0, hiddenInside: 0, connections: [], hasChildren: false }
      let nextVisibleParent = visibleParent
      if (node === root || !archived) {
        nodes.set(key, row)
        if (parent?.endpoint) {
          let ancestor = parent
          while (ancestor && !nodes.has(ancestor.key)) ancestor = ancestor.parent
          if (ancestor) ancestor.hasChildren = true
        }
        if (!visibleParent) rows.push(row)
        if (folded.has(key)) nextVisibleParent ||= key
      }
      markSameNames(node.children, labels)
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], parent: row, visibleParent: nextVisibleParent })
      }
    }
    return { card, rows }
  })
  const links = []
  const visibleDirections = new Set()
  for (const edge of edges || []) {
    if (edge.deleted) continue
    const a = nodes.get(endpointKey(edge.a)), b = nodes.get(endpointKey(edge.b))
    if (!a || !b || a.archived || b.archived) continue
    const left = nodes.get(a.representative), right = nodes.get(b.representative)
    const link = { edge, a, b, start: left, end: right, lane: 0 }
    links.push(link)
    left.connections.push(link)
    if (left !== right) right.connections.push(link)
    if (left === right) left.hiddenInside++
    else {
      visibleDirections.add(left.key + '>' + right.key)
      if (left !== a) left.hiddenOut++
      if (right !== b) right.hiddenIn++
    }
  }
  for (const link of links) {
    if (visibleDirections.has(link.end.key + '>' + link.start.key)) {
      // Use stable, separate lanes even if folding projects other nodes onto this pair.
      link.lane = link.start.key < link.end.key ? -1 : 1
    }
  }
  return { nodes, boxes, links }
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

/** Use the gutter for same-side connections and a cubic between facing ports.
 * A collapsed pair attached to one proxy is represented by its count and list. */
export function wireRoute(p, q, layout, ordinal, lane = 0) {
  if (p.x === q.x && p.y === q.y) return null
  // Leave the arrow tip outside the destination's circular port.
  q = { ...q, x: q.x + q.side * 8 }
  const boxes = [...layout.boxes.values()]
  const intersects = (a, b, box) => Math.max(a.x,b.x) > box.x && Math.min(a.x,b.x) < box.x + box.width &&
    Math.max(a.y,b.y) > box.y && Math.min(a.y,b.y) < box.y + box.height
  const top = { x: p.x, y: Math.min(p.y, q.y) - Math.abs(lane) * 14 }
  const bottom = { x: q.x, y: Math.max(p.y, q.y) + Math.abs(lane) * 14 }
  if (!layout.narrow && p.side !== q.side && (q.x - p.x) * p.side > 24 && !boxes.some(box => intersects(top, bottom, box))) {
    const bend = Math.max(20, Math.abs(q.x - p.x) * .55)
    if (lane) {
      const x = (p.x + q.x) / 2, y = (p.y + q.y) / 2 + lane * 14
      const reach = Math.min(64, bend * .45) * p.side
      return { d: `M ${p.x} ${p.y} C ${p.x + reach} ${p.y}, ${x - reach} ${y}, ${x} ${y} S ${q.x - reach} ${q.y}, ${q.x} ${q.y}`,
        arrow: { x, y, angle: p.side > 0 ? 0 : 180 } }
    }
    return { d: `M ${p.x} ${p.y} C ${p.x + p.side * bend} ${p.y}, ${q.x + q.side * bend} ${q.y}, ${q.x} ${q.y}` }
  }
  // Keep both tracks outside the hit area of a touch port (19px either side).
  const gap = layout.narrow ? (lane ? 36 + lane * 10 : 34 + ordinal % 5) :
    (lane ? 31 + lane * 9 : 22 + (ordinal % 5) * 3)
  const rise = layout.narrow ? 0 : lane * 8
  const start = { x: p.x + p.side * gap, y: p.y + rise }
  const end = { x: q.x + q.side * (gap - 8), y: q.y + rise }
  const minX = boxes.reduce((low, box) => Math.min(low, box.x), Infinity)
  const maxX = boxes.reduce((high, box) => Math.max(high, box.x + box.width), 0)
  const rails = layout.narrow ? [minX - gap] : [start.x, end.x, (start.x + end.x) / 2 + lane * 9, minX - gap, maxX + gap]
  let best, score = Infinity
  function consider(midpoints) {
    const points = [start, ...midpoints, end]
    let cost = 0
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      cost += Math.abs(b.x - a.x) + Math.abs(b.y - a.y)
      for (const box of boxes) if (intersects(a, b, box)) cost += 100000
    }
    if (cost < score) { best = points; score = cost }
  }
  for (const x of rails) consider([{ x, y: start.y }, { x, y: end.y }])
  if (!layout.narrow && score >= 100000) {
    for (const box of boxes) {
      for (const y of [Math.max(4, box.y - gap), box.y + box.height + gap]) consider([{ x: start.x, y }, { x: end.x, y }])
    }
  }
  const points = [p, { x: start.x, y: p.y }, ...best, { x: end.x, y: q.y }, q]
    .filter((pt, i, arr) => !i || pt.x !== arr[i - 1].x || pt.y !== arr[i - 1].y)
  let path = 'M ' + p.x + ' ' + p.y
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1]
    const r = Math.min(10, Math.hypot(a.x - b.x, a.y - b.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2)
    path += ` L ${b.x + Math.sign(a.x - b.x) * r} ${b.y + Math.sign(a.y - b.y) * r} Q ${b.x} ${b.y} ${b.x + Math.sign(c.x - b.x) * r} ${b.y + Math.sign(c.y - b.y) * r}`
  }
  let arrow
  if (lane) {
    // Show direction on one long run, away from the ends where opposite paths converge.
    let longest = 0
    for (let i = 1; i < points.length - 2; i++) {
      const a = points[i], b = points[i + 1], dx = b.x - a.x, dy = b.y - a.y
      const length = Math.abs(dx) + Math.abs(dy)
      if (length > longest) {
        longest = length
        arrow = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, angle: Math.atan2(dy, dx) * 180 / Math.PI }
      }
    }
  }
  return { d: path + ' L ' + q.x + ' ' + q.y, arrow }
}
