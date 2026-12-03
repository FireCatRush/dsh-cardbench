import { buildNetwork, endpointKey } from './network-model.js'
import { wireRoute } from './network-routing.js'

export const frameWidth = 244
export const noteHeight = 166
const rowHeight = 44
const rootHeader = 148
const gutter = 6

// The DOM uses these same world-space measurements. Zoom, pan and pointer drags
// do not require measuring every nested control again.
export function buildCanvasFrames(cards, threads, edges, getTree, overrides, branch) {
  const folded = new Set()
  for (const card of cards) {
    if (card.status !== 'active' && !card.pendingAction) continue
    const { nodes } = getTree(card)
    const origin = branch?.cardId === card.id ? nodes.get(branch.nodeId) : null
    for (const node of nodes.values()) {
      if (!node.children.length) continue
      const key = endpointKey({ cardId: card.id, nodeId: node.id })
      if (overrides.get(key) ?? node.depth >= (origin?.depth ?? 0) + 2) folded.add(key)
    }
    // A branch can be reached directly from a deeper breadcrumb or a proxy.
    for (let node = origin?.parent; node; node = node.parent) folded.delete(endpointKey({ cardId: card.id, nodeId: node.id }))
  }
  const graph = buildNetwork(cards, threads, edges, folded, getTree)
  const frames = new Map(), byKey = new Map()
  for (const { card, rows } of graph.boxes) {
    for (const row of rows) {
      const parent = byKey.get(row.visibleAncestor?.key)
      const isOrigin = branch?.cardId === card.id && branch.nodeId === row.endpoint.nodeId
      if (branch && !parent && !isOrigin) continue
      const boardRoot = !branch && !parent
      const depth = parent ? parent.depth + 1 : 0
      const frame = { row, depth, children: [], top: 0, inset: 0, absTop: 0, absInset: 0,
        head: boardRoot ? (row.hasChildren ? rootHeader : noteHeight) : rowHeight, boardRoot }
      if (parent) parent.children.push(frame)
      else frames.set(card.id, frame)
      byKey.set(row.key, frame)
    }
  }
  // Bottom-up heights, then top-down anchor offsets. Both passes are iterative
  // so long imported hierarchies do not consume the JavaScript call stack.
  const ordered = [...byKey.values()]
  for (let i = ordered.length - 1; i >= 0; --i) {
    const frame = ordered[i]
    let height = frame.head
    for (const child of frame.children) {
      child.top = height
      child.inset = child.depth <= 5 ? gutter : 0
      height += child.height + gutter
    }
    frame.height = height
  }
  for (const frame of ordered) {
    for (const child of frame.children) {
      child.absTop = frame.absTop + child.top
      child.absInset = frame.absInset + child.inset
    }
  }
  return { graph, frames, byKey, folded }
}

export function canvasConnections(model, visibleIds) {
  const wires = [], hidden = new Map()
  for (const wire of model.graph.wires.values()) {
    const a = wire.start.endpoint.cardId, b = wire.end.endpoint.cardId
    if (a === b || !visibleIds.has(a) || !visibleIds.has(b)) continue
    wires.push(wire)
    for (const link of wire.links) {
      for (const [actual, shown] of [[link.a, link.start], [link.b, link.end]]) {
        if (actual === shown) continue
        if (!hidden.has(shown.key)) hidden.set(shown.key, [])
        hidden.get(shown.key).push(link)
      }
    }
  }
  return { wires, hidden }
}

export function canvasWirePath(wire, frames, places, index) {
  const a = places.get(wire.start.endpoint.cardId), b = places.get(wire.end.endpoint.cardId)
  const overlapX = Math.abs(a.x - b.x) < frameWidth
  const right = overlapX || a.x < b.x
  function anchor(row, place, east) {
    const frame = frames.get(row.key)
    return { x: place.x + (east ? frameWidth - frame.absInset : frame.absInset),
      y: place.y + frame.absTop + (frame.boardRoot ? 27 : rowHeight / 2) }
  }
  const endRight = overlapX || !right
  const start = anchor(wire.start, a, right), end = anchor(wire.end, b, endRight)
  const p = { x: a.x + (right ? frameWidth : 0), y: start.y, side: right ? 1 : -1 }
  const q = { x: b.x + (endRight ? frameWidth : 0), y: end.y, side: endRight ? 1 : -1 }
  const route = wireRoute(p, q, { boxes: places }, index, false, false)
  if (route) return `M ${start.x} ${start.y} L ${route.d.slice(2)} L ${end.x} ${end.y}`
  // A manually overlapped card can completely enclose a port.
  const arm = (right ? 1 : -1) * Math.max(30, Math.abs(end.x - start.x) / 2)
  return `M ${start.x} ${start.y} C ${start.x + arm} ${start.y}, ${end.x + (endRight ? 1 : -1) * Math.abs(arm)} ${end.y}, ${end.x} ${end.y}`
}
