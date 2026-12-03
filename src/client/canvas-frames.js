import { buildNetwork, endpointKey } from './network-model.js'
import { wireRoute } from './network-routing.js'

export const frameWidth = 244
export const noteHeight = 166
const rowHeight = 44
const rootHeader = 148
const gutter = 6

// The DOM uses these same world-space measurements. Zoom, pan and pointer drags
// do not require measuring every nested control again.
export function buildCanvasFrames(cards, threads, edges, getTree, overrides, branch, coarse = false) {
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
      const doubleRow = coarse && !boardRoot && row.hasChildren
      const frame = { row, depth, children: [], top: 0, inset: 0, absTop: 0, absInset: 0,
        head: boardRoot ? (row.hasChildren ? rootHeader : noteHeight) : (doubleRow ? 2 : 1) * rowHeight,
        doubleRow, boardRoot }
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

export function canvasConnections(model, visibleIds, selectedKey = null, showAll = true) {
  const wires = [], hidden = new Map()
  const displayed = row => visibleIds.has(row.endpoint.cardId) && model.byKey.has(row.key)
  const relevant = link => showAll || [link.a, link.b, link.start, link.end].some(row => row.key === selectedKey)
  for (const link of model.graph.links) {
    if (!relevant(link)) continue
    const recorded = new Set()
    for (const [actual, shown, other] of [[link.a, link.start, link.end], [link.b, link.end, link.start]]) {
      if (!displayed(shown) || recorded.has(shown.key) || (actual === shown && displayed(other))) continue
      if (!hidden.has(shown.key)) hidden.set(shown.key, [])
      hidden.get(shown.key).push(link)
      recorded.add(shown.key)
    }
  }
  for (const wire of model.graph.wires.values()) {
    if (!displayed(wire.start) || !displayed(wire.end)) continue
    if (showAll) { wires.push(wire); continue }
    const links = wire.links.filter(relevant)
    if (links.length) wires.push({ ...wire, links,
      arrowStart: links.some(link => link.directed && link.end === wire.start),
      arrowEnd: links.some(link => link.directed && link.end === wire.end) })
  }
  return { wires, hidden }
}

export function canvasWirePath(wire, frames, places, index) {
  const a = places.get(wire.start.endpoint.cardId), b = places.get(wire.end.endpoint.cardId)
  // Every visible frame has one port on its right edge, for either direction.
  function anchor(row, place) {
    const frame = frames.get(row.key)
    return { x: place.x + place.width - frame.absInset,
      y: place.y + frame.absTop + (frame.boardRoot ? frame.head - rowHeight / 2 : rowHeight / 2) }
  }
  const start = anchor(wire.start, a), end = anchor(wire.end, b)
  const p = { x: a.x + a.width, y: start.y, side: 1 }
  const q = { x: b.x + b.width, y: end.y, side: 1 }
  const route = wireRoute(p, q, { boxes: places }, index, false, false)
  if (route) return `M ${start.x} ${start.y} L ${route.d.slice(2)} L ${end.x} ${end.y}`
  // A manually overlapped card can completely enclose a port.
  const arm = Math.max(30, Math.abs(end.x - start.x) / 2)
  return `M ${start.x} ${start.y} C ${start.x + arm} ${start.y}, ${end.x + arm} ${end.y}, ${end.x} ${end.y}`
}
