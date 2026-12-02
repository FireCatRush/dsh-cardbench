const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
const same = (a, b) => a.x === b.x && a.y === b.y

// Only interiors block a line. A wire may start or finish on a card boundary.
function blocked(a, b, boxes) {
  const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x)
  const top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y)
  return boxes.some(box => right > box.x && left < box.x + box.width &&
    bottom > box.y && top < box.y + box.height)
}

function clearance(port, boxes) {
  let room = Infinity
  for (const box of boxes) {
    if (port.y <= box.y || port.y >= box.y + box.height) continue
    const near = port.side === 1 ? box.x - port.x : port.x - (box.x + box.width)
    if (near >= 0) room = Math.min(room, near)
    else if (port.x > box.x && port.x < box.x + box.width) return 0 // Another card covers this port.
  }
  return room
}

const offset = (port, length) => ({ x: port.x + port.side * length, y: port.y })

// Sweep horizontal strips only inside the search window. Each node is an
// entire free interval, so a column of distant obstacles does not create a
// Cartesian grid of unused points. Adjacent strips meet through an open gate.
function corridorPath(start, end, boxes, bounds) {
  const { west, east, north, south } = bounds
  const events = new Map([[north, []], [south, []], [start.y, []], [end.y, []]])
  function event(y, box, enters) {
    if (!events.has(y)) events.set(y, [])
    events.get(y).push({ box, enters })
  }
  for (const box of boxes) {
    if (box.x >= east || box.x + box.width <= west || box.y >= south || box.y + box.height <= north) continue
    event(Math.max(box.y, north), box, true)
    event(Math.min(box.y + box.height, south), box, false)
  }
  const ys = [...events.keys()].sort((a, b) => a - b)
  const active = new Set(), seeds = [], targets = new Set()
  let previous = []
  for (let i = 0; i < ys.length - 1; i++) {
    const low = ys[i], high = ys[i + 1], y = (low + high) / 2
    for (const { box, enters } of events.get(low)) {
      if (enters) active.add(box)
      else active.delete(box)
    }
    const strip = []
    function interval(left, right) {
      if (right <= left) return
      const cell = { left, right, y, neighbors: [] }
      strip.push(cell)
      if (low <= start.y && high >= start.y && left <= start.x && start.x <= right) seeds.push(cell)
      if (low <= end.y && high >= end.y && left <= end.x && end.x <= right) targets.add(cell)
    }
    let left = west
    for (const box of [...active].sort((a, b) => a.x - b.x)) {
      interval(left, Math.min(east, box.x))
      left = Math.max(left, box.x + box.width)
    }
    interval(left, east)
    let a = 0, b = 0
    while (a < previous.length && b < strip.length) {
      const above = previous[a], below = strip[b]
      if (Math.min(above.right, below.right) > Math.max(above.left, below.left)) {
        above.neighbors.push(below)
        below.neighbors.push(above)
      }
      if (above.right <= below.right) a++
      if (below.right <= above.right) b++
    }
    previous = strip
  }
  const queue = [...seeds], seen = new Map(seeds.map(cell => [cell, null]))
  for (let i = 0; i < queue.length; i++) {
    const cell = queue[i]
    if (targets.has(cell)) {
      const route = []
      for (let step = cell; step; step = seen.get(step)) route.push(step)
      route.reverse()
      const points = [start]
      let x = start.x
      for (let j = 1; j < route.length; j++) {
        const from = route[j - 1], to = route[j]
        const left = Math.max(from.left, to.left), right = Math.min(from.right, to.right)
        const pad = Math.min(9, (right - left) / 2)
        const nextX = Math.max(left + pad, Math.min(right - pad, x))
        if (x !== nextX) points.push({ x, y: from.y }, { x: nextX, y: from.y })
        x = nextX
      }
      points.push({ x, y: cell.y }, { x: end.x, y: cell.y }, end)
      return points
    }
    for (const next of cell.neighbors) {
      if (seen.has(next)) continue
      seen.set(next, cell)
      queue.push(next)
    }
  }
  return null
}

function detour(start, end, boxes) {
  const bounds = { west: Math.max(2, Math.min(start.x, end.x) - 56), east: Math.max(start.x, end.x) + 56,
    north: Math.max(2, Math.min(start.y, end.y) - 56), south: Math.max(start.y, end.y) + 56 }
  const nearby = corridorPath(start, end, boxes, bounds)
  if (nearby) return nearby
  for (const box of boxes) {
    bounds.west = Math.min(bounds.west, Math.max(2, box.x - 16))
    bounds.east = Math.max(bounds.east, box.x + box.width + 16)
    bounds.north = Math.min(bounds.north, Math.max(2, box.y - 16))
    bounds.south = Math.max(bounds.south, box.y + box.height + 16)
  }
  return corridorPath(start, end, boxes, bounds)
}

function roundedPath(points, boxes) {
  const turns = []
  for (const point of points) {
    let last = turns.at(-1)
    if (last && same(last, point)) continue
    const prev = turns.at(-2)
    if (prev && (prev.x === last.x && last.x === point.x || prev.y === last.y && last.y === point.y)) turns.pop()
    turns.push(point)
  }
  let d = 'M ' + turns[0].x + ' ' + turns[0].y
  for (let i = 1; i < turns.length - 1; i++) {
    const a = turns[i - 1], b = turns[i], c = turns[i + 1]
    const r = Math.min(10, distance(a, b) / 2, distance(b, c) / 2)
    const before = { x: b.x + Math.sign(a.x - b.x) * r, y: b.y + Math.sign(a.y - b.y) * r }
    const after = { x: b.x + Math.sign(c.x - b.x) * r, y: b.y + Math.sign(c.y - b.y) * r }
    if (blocked(before, after, boxes)) d += ' L ' + b.x + ' ' + b.y
    else d += ' L ' + before.x + ' ' + before.y + ' Q ' + b.x + ' ' + b.y + ' ' + after.x + ' ' + after.y
  }
  const last = turns.at(-1)
  return d + ' L ' + last.x + ' ' + last.y
}

export function wireRoute(p, q, layout, ordinal, arrowStart = false, arrowEnd = true) {
  if (same(p, q)) return null
  const boxes = [...layout.boxes.values()]
  const roomA = clearance(p, boxes), roomB = clearance(q, boxes)
  if (!roomA || !roomB) return null
  const a = offset(p, Math.min(arrowStart ? 8 : 0, roomA / 4))
  const b = offset(q, Math.min(arrowEnd ? 8 : 0, roomB / 4))
  if (p.side !== q.side && (b.x - a.x) * p.side > 0 && !blocked(a, b, boxes)) {
    const arm = Math.abs(b.x - a.x) * .5
    return { bounds: pathBounds([p, q]), d: 'M ' + a.x + ' ' + a.y + ' C ' + (a.x + p.side * arm) + ' ' + a.y + ' ' +
      (b.x + q.side * arm) + ' ' + b.y + ' ' + b.x + ' ' + b.y }
  }
  const gap = layout.narrow ? 34 + ordinal % 5 : 24 + (ordinal % 5) * 3
  const start = offset(p, Math.min(gap, roomA / 2)), end = offset(q, Math.min(gap, roomB / 2))
  let best = null, bestLength = Infinity
  function consider(midpoints) {
    const points = [start, ...midpoints, end]
    let length = 0
    for (let i = 1; i < points.length; i++) {
      if (blocked(points[i - 1], points[i], boxes)) return
      length += distance(points[i - 1], points[i])
    }
    if (length < bestLength) { best = points; bestLength = length }
  }
  const west = boxes.reduce((min, box) => Math.min(min, box.x), Infinity) - gap
  const east = boxes.reduce((max, box) => Math.max(max, box.x + box.width), 0) + gap
  const rails = layout.narrow ? [west] : [start.x, end.x, (start.x + end.x) / 2, west, east]
  for (const x of rails) consider([{ x, y: start.y }, { x, y: end.y }])
  best ||= detour(start, end, boxes)
  return best && { bounds: pathBounds([p, ...best, q]), d: roundedPath([a, ...best, b], boxes) }
}

function pathBounds(points) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const p of points) {
    left = Math.min(left, p.x); right = Math.max(right, p.x)
    top = Math.min(top, p.y); bottom = Math.max(bottom, p.y)
  }
  return { left, right, top, bottom }
}
