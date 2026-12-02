import { pendingThreadAction } from '../shared/thread-status.js'

// Storage IDs permit letters, digits, underscores and hyphens. A slash is an
// unambiguous separator, including when a root and its card have the same ID.
export const endpointKey = ({ cardId, nodeId }) => cardId + '/' + nodeId
export const rowHeight = 44
export const headerHeight = 48

/** Project the normalized outline into active graph endpoints. Archived nodes
 * may have active descendants. Keep their names in the path to those nodes. */
export function buildNetwork(cards, threads, edges, folded, makeTree) {
  const byCard = new Map()
  for (const thread of threads) {
    if (!byCard.has(thread.cardId)) byCard.set(thread.cardId, [])
    byCard.get(thread.cardId).push(thread)
  }
  const nodes = new Map()
  const cardsInOrder = cards.filter(card => card.status === 'active' && !card.pendingAction)
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id))
  const boxes = cardsInOrder.map(card => {
    const root = makeTree(card, byCard.get(card.id) || []).root
    const rows = []
    const stack = [{ node: root, parent: null, visibleParent: null, depth: 0 }]
    while (stack.length) {
      const { node, parent, visibleParent, depth } = stack.pop()
      const pending = pendingThreadAction(node.thread)
      const archived = node !== root && Boolean(node.thread?.archivedAt) && !pending
      const endpoint = { cardId: card.id, nodeId: node.id }
      const key = endpointKey(endpoint)
      const row = { key, endpoint, parent, title: node.title, depth, index: rows.length, writable: !node.thread?.archivedAt && !pending,
        representative: visibleParent || key, hiddenEdges: new Set(), connections: [], hasChildren: false }
      let nextVisibleParent = visibleParent
      if (!archived) {
        nodes.set(key, row)
        if (parent?.endpoint) {
          let ancestor = parent
          while (ancestor && !nodes.has(ancestor.key)) ancestor = ancestor.parent
          if (ancestor) ancestor.hasChildren = true
        }
        if (!visibleParent) rows.push(row)
        if (folded.has(key)) nextVisibleParent ||= key
      }
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], parent: row, visibleParent: nextVisibleParent,
          depth: archived ? depth : depth + 1 })
      }
    }
    return { card, rows }
  })
  const links = []
  for (const edge of edges || []) {
    if (edge.deleted) continue
    const a = nodes.get(endpointKey(edge.a)), b = nodes.get(endpointKey(edge.b))
    if (!a?.writable || !b?.writable) continue
    const link = { edge, a, b }
    links.push(link)
    const left = nodes.get(a.representative), right = nodes.get(b.representative)
    left.connections.push(link)
    if (left !== right) right.connections.push(link)
    if (left !== a) left.hiddenEdges.add(edge.id)
    if (right !== b) right.hiddenEdges.add(edge.id)
  }
  return { nodes, boxes, links }
}

export function nodePath(row) {
  const names = []
  for (let node = row; node; node = node.parent) names.push(node.title)
  return names.reverse().join(' › ')
}

// Per-client layout, independent of card revisions, session IDs and board order.
export function layoutNetwork(boxes, width, positions) {
  const narrow = width < 600
  const gutter = narrow ? 40 : 32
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
export function wirePath(p, q, layout, ordinal) {
  if (p.x === q.x && p.y === q.y) return ''
  const boxes = [...layout.boxes.values()]
  const intersects = (a, b, box) => Math.max(a.x,b.x) > box.x && Math.min(a.x,b.x) < box.x + box.width &&
    Math.max(a.y,b.y) > box.y && Math.min(a.y,b.y) < box.y + box.height
  if (!layout.narrow && p.side !== q.side && (q.x - p.x) * p.side > 24 && !boxes.some(box => intersects(p, q, box))) {
    const bend = Math.max(20, Math.abs(q.x - p.x) * .55)
    return `M ${p.x} ${p.y} C ${p.x + p.side * bend} ${p.y}, ${q.x + q.side * bend} ${q.y}, ${q.x} ${q.y}`
  }
  const gap = 14 + (ordinal % 5) * 4
  const start = { x: p.x + p.side * gap, y: p.y }
  const end = { x: q.x + q.side * gap, y: q.y }
  const minX = boxes.reduce((low, box) => Math.min(low, box.x), Infinity)
  const maxX = boxes.reduce((high, box) => Math.max(high, box.x + box.width), 0)
  const rails = layout.narrow ? [minX - gap] : [start.x, end.x, (start.x + end.x) / 2, minX - gap, maxX + gap]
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
  for (const x of rails) consider([{ x, y: p.y }, { x, y: q.y }])
  if (!layout.narrow && score >= 100000) {
    for (const box of boxes) {
      for (const y of [Math.max(4, box.y - gap), box.y + box.height + gap]) consider([{ x: start.x, y }, { x: end.x, y }])
    }
  }
  const points = [p, ...best, q].filter((pt, i, arr) => !i || pt.x !== arr[i - 1].x || pt.y !== arr[i - 1].y)
  let path = 'M ' + p.x + ' ' + p.y
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1]
    const r = Math.min(10, Math.hypot(a.x - b.x, a.y - b.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2)
    path += ` L ${b.x + Math.sign(a.x - b.x) * r} ${b.y + Math.sign(a.y - b.y) * r} Q ${b.x} ${b.y} ${b.x + Math.sign(c.x - b.x) * r} ${b.y + Math.sign(c.y - b.y) * r}`
  }
  return path + ' L ' + q.x + ' ' + q.y
}
