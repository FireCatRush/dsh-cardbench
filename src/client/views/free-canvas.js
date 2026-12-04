import { createLinkPreview, trackCanvasGesture } from '../canvas-gesture.js'
import { createPortHitTest } from '../canvas-port-hit.js'
import { paintCamera, rootRenderBounds, rootsInBounds, viewportPoint, watchCanvasWheel, worldPoint, zoomAt } from '../canvas-camera.js'
import { buildCanvasFrames, canvasConnections, frameWidth as cardWidth, noteHeight as cardHeight } from '../canvas-frames.js'
import { createFrameViews } from './canvas-frames.js'
import { createCanvasRelations } from './canvas-relations.js'
import { createCanvasFinder } from './canvas-finder.js'
import { endpointKey, nodePath } from '../network-model.js'

const gap = 22
const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const byCreation = (a, b) => (a.order || 0) - (b.order || 0) ||
  (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id)

// Leave saved coordinates in place. Unplaced notes flow down their own
// column, reserving enough space for the branches currently expanded.
function layout(cards, positions, frames, scope) {
  const ordered = cards.filter(card => card.status === scope).sort(byCreation)
  const ids = new Set(ordered.map(card => card.id))
  const heightOf = id => frames?.get(id)?.height ?? cardHeight
  const places = new Map()
  const columns = Array.from({length:3}, (_, i) => ({
    x: gap + i * (cardWidth + gap), nextY: gap, obstacles: [], index: 0,
  }))
  for (const p of positions.filter(p => ids.has(p.id)).sort((a,b) => a.y - b.y)) {
    const box = { ...p, height:heightOf(p.id), width:cardWidth }
    places.set(p.id, box)
    for (const column of columns) {
      if (Math.abs(p.x - column.x) < cardWidth + gap) column.obstacles.push(box)
    }
  }
  ordered.forEach((card, i) => {
    if (places.has(card.id)) return
    const column = columns[i % columns.length]
    const height = heightOf(card.id)
    let y = column.nextY
    while (column.index < column.obstacles.length) {
      const obstacle = column.obstacles[column.index]
      if (y + height + gap <= obstacle.y) break
      y = Math.max(y, obstacle.y + obstacle.height + gap)
      column.index++
    }
    places.set(card.id, { id:card.id, x:column.x, y, width:cardWidth, height, rev:0, z:0 })
    column.nextY = y + height + gap
  })
  return places
}

function cameraKey(scope) { return 'dsh-cardbench.canvas.camera.v1.' + scope }
function readCamera(scope) {
  try {
    const camera = JSON.parse(window.sessionStorage.getItem(cameraKey(scope)))
    if (Number.isFinite(camera?.x) && Number.isFinite(camera.y) && camera.scale > 0 && camera.scale <= 3) return camera
  } catch { /* Viewport preferences are optional. */ }
  return { x: 0, y: 0, scale: 1 }
}

export function createFreeCanvas({ React, tr, controller }) {
  const h = React.createElement
  const { Frame, WireLayer, ArrowMarker } = createFrameViews({ React, tr })
  const { useRelations, RelationList, PortChoices } = createCanvasRelations({ React, tr, controller })
  const CanvasFinder = createCanvasFinder({ React, tr })
  return function FreeCanvas({ cards, visible, renderNote, scope, target, onOpenNode, onRevealCard, toolsId }) {
    const positions = controller.useStore(state => state.positions)
    const threads = controller.useStore(state => state.threads)
    const edges = controller.useStore(state => state.edges)
    const [folds, setFolds] = React.useState(() => new Map())
    const [branch, setBranch] = React.useState(null)
    const [branchFolds, setBranchFolds] = React.useState(() => new Map())
    const listOrigin = React.useRef(null), handledTarget = React.useRef(null)
    const previewLine = React.useRef(null), sourceLabel = React.useRef(null), branchBox = React.useRef(null)
    const surface = React.useRef(null)
    const hits = React.useMemo(() => createPortHitTest(surface), [])
    const preview = React.useMemo(() => createLinkPreview(previewLine, hits), [hits])
    const previewMarker = 'cb-link-arrow-' + React.useId()
    const [branchWidth, setBranchWidth] = React.useState(cardWidth)
    const dragPaint = React.useRef(null), focusRequest = React.useRef(null)
    const frames = React.useMemo(() => scope === 'active'
      ? buildCanvasFrames(cards, edges, controller.getBoardTree, folds) : null, [scope, cards, threads, edges, folds])
    const visibleIds = React.useMemo(() => new Set(visible.map(card => card.id)), [visible])
    const editing = useRelations(frames?.graph, edges, visibleIds)
    const liveEditing = React.useRef(editing)
    React.useLayoutEffect(() => { liveEditing.current = editing })
    const branchCard = branch && visibleIds.has(branch.cardId) && controller.findCard(branch.cardId)
    const branchModel = React.useMemo(() => branchCard
      ? buildCanvasFrames(cards, edges, controller.getBoardTree, branchFolds, branch) : null,
    [branchCard, cards, threads, edges, branch, branchFolds])
    const branchFrame = branchModel?.frames.get(branch?.cardId)
    const displayModel = branchFrame ? branchModel : frames
    const picked = displayModel?.graph.nodes.get(editing.picked)
    const selected = picked && visibleIds.has(picked.endpoint.cardId) && displayModel.byKey.get(picked.representative)?.row
    const selectedKey = selected?.key
    const connections = React.useMemo(() => frames && canvasConnections(frames, visibleIds, selectedKey, editing.all),
      [frames, visibleIds, selectedKey, editing.all])
    const branchConnections = React.useMemo(() => branchModel && canvasConnections(branchModel, visibleIds, selectedKey, editing.all),
      [branchModel, visibleIds, selectedKey, editing.all])
    const branchPlaces = React.useMemo(() => branchFrame && new Map([[branch.cardId,
      { x: 0, y: 0, width: branchWidth, height: branchFrame.height }]]), [branchFrame, branchWidth])
    React.useLayoutEffect(() => {
      if (!branchBox.current) return
      const box = branchBox.current
      const measure = () => setBranchWidth(box.clientWidth)
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(box)
      return () => observer.disconnect()
    }, [Boolean(branchFrame)])
    const places = React.useMemo(() => layout(cards, positions, frames?.frames, scope), [cards, positions, frames, scope])
    const focusedControl = React.useRef(null)
    const toolbar = React.useRef(null)
    const world = React.useRef(null)
    const zoomLabel = React.useRef(null)
    const camera = React.useRef(null)
    if (!camera.current) camera.current = readCamera(scope)
    // Small boards kept their full renderer in the 20-card comparison.
    const windowed = scope === 'active' && visible.length > 20
    const latestBounds = React.useRef(null)
    if (windowed && !latestBounds.current) latestBounds.current = rootRenderBounds(camera.current, window.innerWidth, window.innerHeight)
    const scene = React.useRef(null)
    const [, setRenderBounds] = React.useState(null)
    const [finding, setFinding] = React.useState(false)
    const gesture = React.useRef(null)
    const keyboardGrip = React.useRef(null)
    const skipClick = React.useRef(false)
    const [placing, setPlacing] = React.useState(null)
    const [pending, setPending] = React.useState(() => new Map())
    const displayPlaces = React.useMemo(() => {
      if (!pending.size) return places
      const next = new Map(places)
      for (const [id, preview] of pending) {
        const saved = places.get(id)
        if (saved?.rev === preview.rev) next.set(id, { ...saved, ...preview })
      }
      return next
    }, [pending, places])
    const ordered = React.useMemo(() => visible.slice().sort((a,b) => (places.get(a.id).z || 0) - (places.get(b.id).z || 0)),
      [visible, places])
    let drawOrder = ordered, pinned = null
    if (windowed && !branchFrame) {
      const stage = surface.current
      pinned = new Set(pending.keys())
      pinned.add(picked?.endpoint.cardId)
      pinned.add(frames.graph.nodes.get(editing.source)?.endpoint.cardId)
      pinned.add(placing?.id)
      if (stage?.contains(stage.ownerDocument.activeElement)) {
        pinned.add(stage.ownerDocument.activeElement.closest('[data-canvas-id]')?.dataset.canvasId)
      }
      pinned.add(stage?.querySelector('[data-canvas-id][data-held]')?.dataset.canvasId)
      drawOrder = rootsInBounds(ordered, displayPlaces, latestBounds.current, pinned)
    }
    React.useLayoutEffect(() => {
      scene.current = pinned && { ordered, places: displayPlaces, pinned, mounted: drawOrder }
    })
    const wirePlaces = React.useMemo(() => connections?.wires.length
      ? new Map(visible.map(card => [card.id, displayPlaces.get(card.id)])) : null, [connections, visible, displayPlaces])
    const visibleKey = React.useMemo(() => visible.map(card => card.id).sort().join('|'), [visible])
    function saveCamera() {
      try { window.sessionStorage.setItem(cameraKey(scope), JSON.stringify(camera.current)) } catch { /* In-memory pan and zoom. */ }
    }
    function syncBounds(next) {
      if (!windowed) return
      const stage = surface.current
      if (!stage) return
      const rect = rootRenderBounds(next, stage.clientWidth, stage.clientHeight)
      const previous = latestBounds.current
      if (previous && rect.left === previous.left && rect.top === previous.top &&
          rect.right === previous.right && rect.bottom === previous.bottom) return
      latestBounds.current = rect
      const current = scene.current
      if (!current) return
      const nextCards = rootsInBounds(current.ordered, current.places, rect, current.pinned)
      if (nextCards.length === current.mounted.length && nextCards.every((card, i) => card === current.mounted[i])) return
      setRenderBounds(rect)
    }
    function displayCamera(next, save = false) {
      hits.invalidate()
      camera.current = next
      paintCamera(world.current, zoomLabel.current, next)
      syncBounds(next)
      preview.repaint()
      if (save) saveCamera()
    }
    function fit() {
      if (!visible.length) return
      const w = surface.current.clientWidth, height = surface.current.clientHeight
      let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
      for (const card of visible) {
        const { x, y, height } = displayPlaces.get(card.id)
        left = Math.min(left,x); right = Math.max(right,x + cardWidth)
        top = Math.min(top,y); bottom = Math.max(bottom,y + height)
      }
      const available = Math.max(16, height - 12)
      const scale = Math.max(.00001, Math.min(1, (w - 32) / (right - left), (available - 16) / (bottom - top)))
      displayCamera({ x:(w - (right - left) * scale) / 2 - left * scale,
        y:(available - (bottom - top) * scale) / 2 - top * scale, scale }, true)
    }
    function zoom(factor, point) {
      const center = point || { x: surface.current.clientWidth / 2, y: surface.current.clientHeight / 2 }
      displayCamera(zoomAt(camera.current, center, factor, .025), !point)
    }
    React.useLayoutEffect(() => {
      displayCamera(camera.current)
      const stopWheel = watchCanvasWheel(surface.current, zoom, () => Boolean(gesture.current), saveCamera)
      const observer = new ResizeObserver(() => {
        hits.invalidate()
        syncBounds(camera.current)
        preview.repaint()
      })
      observer.observe(surface.current)
      return () => { observer.disconnect(); stopWheel() }
    }, [scope, windowed])
    React.useLayoutEffect(() => {
      if (placing && !visibleIds.has(placing.id)) setPlacing(null)
      const { x, y, scale } = camera.current
      const { clientWidth:w, clientHeight:height } = surface.current
      if (!gesture.current && w && height && !visible.some(card => {
        const p = places.get(card.id)
        return p.x * scale + x < w && (p.x + cardWidth) * scale + x > 0 &&
          p.y * scale + y < height && (p.y + p.height) * scale + y > 0
      })) fit()
    }, [visibleKey])

    React.useEffect(() => {
      if (scope !== 'active') return
      function placement() {
        const { x, y, scale } = camera.current
        const stage = surface.current
        const left = Math.round((stage.clientWidth / 2 - x) / scale - cardWidth / 2)
        const top = Math.round((stage.clientHeight / 2 - y) / scale - cardHeight / 2)
        const all = [...places.values()]
        for (let i = 0; ; i++) {
          const px = left + (i % 3) * (cardWidth + gap), py = top + Math.floor(i / 3) * (cardHeight + gap)
          if (!all.some(p => Math.abs(p.x - px) < cardWidth + 6 && p.y < py + cardHeight + 6 && py < p.y + p.height + 6)) return { x:px, y:py }
        }
      }
      controller.elements.canvasPlacement = placement
      return () => { if (controller.elements.canvasPlacement === placement) controller.elements.canvasPlacement = null }
    }, [places, scope])

    async function move(p, x, y) {
      x = Math.round(x); y = Math.round(y)
      if (pending.has(p.id) || (x === p.x && y === p.y)) return
      setPending(current => new Map(current).set(p.id,{x,y,rev:p.rev}))
      try { await controller.moveCard(p.id,x,y,p.rev) }
      finally { setPending(current => { const next = new Map(current); next.delete(p.id); return next }) }
    }
    function sourceAnchor() {
      if (!editing.pending) return null
      // A filtered source or an endpoint in another focused branch is represented
      // by the persistent source label below the canvas.
      return surface.current?.querySelector('[data-port="' + CSS.escape(editing.source) + '"]') ?? sourceLabel.current
    }
    function onPointerMove(e) {
      if (!e.isPrimary || !editing.source || (e.pointerType === 'touch' && !e.buttons)) return
      const port = sourceAnchor()
      if (port && !editing.choices) preview.point(port, e.clientX, e.clientY, e.pointerType)
    }
    React.useLayoutEffect(() => {
      hits.invalidate()
      if (gesture.current && !gesture.current.target.isConnected) gesture.current.cancel()
      const anchor = sourceAnchor()
      if (!anchor || editing.choices) { preview.clear(); return }
      preview.repaint(anchor)
    })
    React.useLayoutEffect(() => () => { gesture.current?.cancel(); preview.clear() }, [preview, scope])
    function onPointerDown(e) {
      keyboardGrip.current = null
      skipClick.current = false
      if (placing || !e.isPrimary || e.button !== 0) return
      if (editing.choices || e.target.closest('.cb-canvas-proxies, dialog')) return
      const ports = frames ? hits.at(e.clientX, e.clientY, e.pointerType, editing.source) : []
      const nativePort = e.target.closest('[data-port]')
      if (ports.length || nativePort) {
        const port = ports[0] || nativePort
        if (!ports.length && !editing.source) return
        const row = frames.graph.nodes.get(port.dataset.port)
        const source = editing.source || (ports.length === 1 ? row.key : null)
        const startX = e.clientX, startY = e.clientY
        gesture.current?.cancel()
        if (!editing.source && source) editing.start(row)
        const origin = editing.source ? sourceAnchor() : port
        if (source && origin) preview.point(origin, startX, startY, e.pointerType)
        gesture.current = trackCanvasGesture(e, port, {
          finish(dx, dy, moved) {
            gesture.current = null
            skipClick.current = true
            // The Host can change a node or edge while this pointer is held.
            const current = liveEditing.current
            if (current.source !== source) return
            if (!source) current.finishPorts(null, ports)
            else if (!moved && editing.source && !ports.length && nativePort?.dataset.port === source) current.cancel()
            else if (moved || editing.source) current.finishPorts(source, hits.at(startX + dx, startY + dy, e.pointerType, source))
            if (e.pointerType === 'touch') preview.clear()
          },
          cancel() {
            gesture.current = null
            skipClick.current = true
            preview.clear()
            editing.cancel()
          },
        })
        return
      }
      if (branchFrame) return
      const grip = e.target.closest('.cb-drag-handle')
      if (!grip && !e.target.classList.contains('cb-canvas-ground')) return
      const slot = grip?.closest('[data-canvas-id]')
      const p = slot && places.get(slot.dataset.canvasId)
      if (p && pending.has(p.id)) return
      gesture.current?.cancel()
      const from = camera.current
      const startX = e.clientX, startY = e.clientY
      function paintMove(dx,dy) {
        if (slot) {
          slot.dataset.held = ''
          slot.style.transform = 'translate(' + (p.x + dx/from.scale - slot.offsetLeft) + 'px,' + (p.y + dy/from.scale - slot.offsetTop) + 'px)'
          dragPaint.current?.(p.id, { x: p.x + dx/from.scale, y: p.y + dy/from.scale })
        } else displayCamera({ ...from, x:from.x + dx, y:from.y + dy })
      }
      function clear() {
        gesture.current = null
        if (slot) { delete slot.dataset.held; slot.style.removeProperty('transform'); dragPaint.current?.(p.id) }
      }
      gesture.current = trackCanvasGesture(e, grip || e.target, {
        paint:paintMove,
        finish(dx,dy,moved) {
          clear()
          // A claimed touchstart need not synthesize click. Handle taps here
          // and ignore the optional compatibility click from this sequence.
          skipClick.current = Boolean(p) || moved
          if (!moved) {
            if (p) setPlacing(p)
            else if (editing.source) editing.finishPorts(editing.source, [])
            return
          }
          if (p) {
            const bounds = surface.current.getBoundingClientRect()
            const x = startX + dx, y = startY + dy
            if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
              void move(p, p.x + dx/from.scale, p.y + dy/from.scale)
            }
          }
          else displayCamera({ ...from, x:from.x + dx, y:from.y + dy },true)
        },
        cancel() { clear(); if (!slot && world.current) displayCamera(from) },
      })
    }
    function onClick(e) {
      if (skipClick.current && e.detail) { e.stopPropagation(); return }
      if (e.target.closest('.cb-canvas-tools, .cb-canvas-prompt, .cb-canvas-proxies, dialog')) return
      if (!placing && editing.source && !e.target.closest('button, a, input, select') &&
          e.target.closest('.cb-frame, .cb-branch-frame, .cb-canvas-branch')) {
        e.stopPropagation()
        editing.finishPorts(editing.source, [])
        return
      }
      if (placing) {
        e.stopPropagation()
        if (e.target.closest('.cb-drag-handle')?.closest('[data-canvas-id]')?.dataset.canvasId !== placing.id) {
          const target = e.target.getBoundingClientRect()
          const pointer = e.detail ? e : { clientX: target.left + target.width / 2, clientY: target.top + target.height / 2 }
          const point = worldPoint(camera.current, viewportPoint(surface.current, pointer))
          void move(placing, point.x - cardWidth / 2, point.y - 24)
        }
        setPlacing(null)
      } else if (e.target.closest('.cb-drag-handle')) {
        const id = e.target.closest('[data-canvas-id]').dataset.canvasId
        if (!pending.has(id)) setPlacing(places.get(id))
      }
    }
    function reveal(control) {
      const card = control.closest('[data-canvas-id]')
      if (!card || gesture.current) return
      const clip = surface.current.getBoundingClientRect()
      const cardBox = card.getBoundingClientRect()
      const bottom = clip.bottom
      const box = cardBox.width <= clip.width - 8 && cardBox.height <= bottom - clip.top - 8 ? cardBox : control.getBoundingClientRect()
      const dx = Math.max(0, clip.left + 4 - box.left) - Math.max(0, box.right - clip.right + 4)
      const dy = Math.max(0, clip.top + 4 - box.top) - Math.max(0, box.bottom - bottom + 4)
      if (dx || dy) {
        const from = camera.current
        displayCamera({ ...from, x:from.x + dx, y:from.y + dy }, true)
      }
    }
    React.useLayoutEffect(() => {
      const grip = keyboardGrip.current
      if (!grip) return
      if (grip.isConnected && grip === grip.ownerDocument.activeElement) reveal(grip)
      if (!pending.has(grip.closest('[data-canvas-id]')?.dataset.canvasId)) keyboardGrip.current = null
    }, [pending, places])
    const branchOrigin = React.useRef(null)
    function requestControl(attribute, key) {
      focusRequest.current = '[' + attribute + '="' + CSS.escape(key) + '"]'
    }
    function focusBranch(row, origin = ['data-canvas-select', row.key]) {
      if (!branchFrame) branchOrigin.current = origin
      setBranchFolds(new Map([[row.key, false]]))
      editing.close()
      setPlacing(null)
      setBranch(row.endpoint)
      requestControl('data-canvas-select', row.key)
    }
    function returnToCanvas() {
      if (branchOrigin.current) requestControl(...branchOrigin.current)
      setBranch(null)
    }
    const requestedReveal = React.useRef(null), preserveCamera = React.useRef(false)
    function locate(row) {
      if (!row) return
      if (!visibleIds.has(row.endpoint.cardId)) {
        requestedReveal.current = row.key
        onRevealCard?.(row.endpoint.cardId)
        return
      }
      editing.select(row.key)
      editing.close()
      // Render the last stretch in a focused frame on a long imported path.
      // Expanding every ancestor would create thousands of nested DOM elements.
      if (row.depth > 5) {
        let parent = row.parent
        while (parent && !frames.graph.nodes.has(parent.key)) parent = parent.parent
        focusBranch(parent ?? row, ['data-canvas-tools-toggle', ''])
        requestControl('data-canvas-select', row.key)
        return
      }
      setBranch(null)
      setFolds(previous => {
        const next = new Map(previous)
        for (let parent = row.parent; parent; parent = parent.parent) next.set(parent.key, false)
        return next
      })
      requestControl('data-canvas-select', row.key)
    }
    function dismissList() {
      editing.close()
      const origin = listOrigin.current
      if (origin?.isConnected) origin.focus({ preventScroll: true })
      else surface.current?.closest('.cb-root')?.querySelector('[data-canvas-tools-toggle]')?.focus({ preventScroll: true })
    }
    function showList(links, origin) {
      listOrigin.current = toolbar.current?.contains(origin)
        ? surface.current.closest('.cb-root')?.querySelector('[data-canvas-tools-toggle]')
        : origin || surface.current.ownerDocument.activeElement
      editing.show(links)
    }
    function openOutline(endpoint, addChild = false) {
      onOpenNode?.(endpoint, addChild, { camera: { ...camera.current }, folds: [...folds], branch,
        branchFolds: [...branchFolds], all: editing.all, directed: editing.directed, list: editing.list,
        branchOrigin: branchOrigin.current, branchScroll: branchBox.current?.parentElement.scrollTop ?? 0 })
    }
    React.useLayoutEffect(() => {
      const row = frames?.graph.nodes.get(requestedReveal.current)
      if (row && visibleIds.has(row.endpoint.cardId)) { requestedReveal.current = null; locate(row) }
      if (!target || handledTarget.current === target || !frames) return
      const endpoint = frames.graph.nodes.get(endpointKey(target)) ?? frames.frames.get(target.cardId)?.row
      if (!endpoint) return
      if (!visibleIds.has(target.cardId)) { onRevealCard?.(target.cardId); return }
      handledTarget.current = target
      const view = target.canvasView
      if (!view) { locate(endpoint); return }
      editing.pick(endpoint.key)
      editing.restore(view)
      setFolds(new Map(view.folds)); setBranchFolds(new Map(view.branchFolds))
      setBranch(view.branch ?? null)
      branchOrigin.current = view.branchOrigin
      if (view.camera) displayCamera(view.camera, true)
      preserveCamera.current = true
      requestControl('data-canvas-select', endpoint.key)
    }, [target, frames, visibleIds])
    React.useLayoutEffect(() => {
      const previous = focusedControl.current
      if (previous && !previous.isConnected) {
        focusedControl.current = null
        // A remote archive or a collapsed ancestor can remove the focused control.
        const stage = surface.current
        if (!focusRequest.current && stage.ownerDocument.activeElement === stage.ownerDocument.body) {
          stage.focus({ preventScroll: true })
        }
      }
      if (!focusRequest.current) return
      const control = surface.current.closest('.cb-root')?.querySelector(focusRequest.current)
      if (!control) return
      focusRequest.current = null
      control.focus({ preventScroll: true })
      if (!preserveCamera.current) {
        if (branchFrame) control.scrollIntoView({ block:'nearest', inline:'nearest' })
        else reveal(control)
      } else if (branchBox.current) branchBox.current.parentElement.scrollTop = target?.canvasView?.branchScroll ?? 0
      preserveCamera.current = false
    })
    React.useEffect(() => {
      if (branch && !branchFrame) setBranch(null)
    }, [branch, branchFrame])
    const controls = {
      editing, selected: selectedKey,
      select: row => editing.pick(row.key),
      open: openOutline, proxy: showList,
      fold(row) {
        const current = branchFrame ? branchModel : frames
        const update = branchFrame ? setBranchFolds : setFolds
        update(previous => new Map(previous).set(row.key, !current.folded.has(row.key)))
        editing.close()
      },
    }
    function onKey(e) {
      if (e.key === 'Escape' && (editing.source || editing.choices)) { e.preventDefault(); e.stopPropagation(); editing.cancel(); return }
      if (e.key === 'Escape' && placing) { e.preventDefault(); e.stopPropagation(); setPlacing(null); return }
      if (branchFrame) {
        if (e.key === 'Escape') {
          e.preventDefault(); e.stopPropagation()
          const parent = branchFrame.row.visibleAncestor
          if (parent) focusBranch(parent)
          else returnToCanvas()
        }
        return
      }
      const delta = arrows[e.key]
      const grip = e.target.closest('.cb-drag-handle')
      if (!delta || (!grip && e.target !== surface.current)) return
      e.preventDefault()
      const step = e.shiftKey ? 32 : 8
      if (grip) {
        const p = places.get(grip.closest('[data-canvas-id]').dataset.canvasId)
        keyboardGrip.current = grip
        setPlacing(null)
        void move(p,p.x + delta[0] * step,p.y + delta[1] * step)
      } else {
        const from = camera.current
        displayCamera({...from, x:from.x - delta[0] * step * 3, y:from.y - delta[1] * step * 3},true)
      }
    }
    const trail = []
    for (let row = branchFrame?.row; row; row = row.parent) trail.push(row)
    trail.reverse()
    const crumbs = trail.length > 4 ? [trail[0], null, ...trail.slice(-2)] : trail
    return h('div', { className:'cb-canvas-shell' },
      h('div',{ className:'cb-free-canvas', ref:surface, tabIndex:0, role:'region', 'aria-label':tr('canvasView'),
      onPointerDown, onPointerMove, onPointerLeave:() => preview.clear(), onScrollCapture:() => { hits.invalidate(); preview.repaint() }, onKeyDown:onKey,
      onFocusCapture:e => {
        focusedControl.current = e.target
        if (!e.target.matches(':focus-visible')) return
        if (!preserveCamera.current) reveal(e.target)
        const origin = sourceAnchor()
        if (origin && e.target.matches('[data-port]')) {
          const box = e.target.getBoundingClientRect()
          preview.point(origin, box.x + box.width / 2, box.y + box.height / 2)
        } else preview.clear()
      },
      onContextMenu:e => {
        if (editing.source || gesture.current) { e.preventDefault(); gesture.current?.cancel(); editing.cancel(); return }
        const wire = e.target.closest('[data-wire]'), port = e.target.closest('[data-port]')
        if (!wire && !port) return
        e.preventDefault()
        const graph = (branchModel || frames).graph
        const links = wire ? (branchConnections || connections).wires.find(item => item.key === wire.dataset.wire)?.links : graph.links.filter(link =>
          [link.a, link.b, link.start, link.end].some(row => row.key === port.dataset.port))
        if (links?.length) showList(links, port)
      },
      onClickCapture:onClick, 'data-placing':placing ? '' : undefined },
      h('div',{className:'cb-canvas-ground', 'aria-hidden':true}),
      h('div',{className:'cb-canvas-world', ref:world}, !branchFrame && drawOrder.map(card => {
        const p = displayPlaces.get(card.id)
        const frame = frames?.frames.get(card.id)
        return h('div',{key:card.id, className:'cb-canvas-slot','data-canvas-id':card.id,
          style:{ left:p.x, top:p.y, width:cardWidth,height:p.height }},
          frame ? h(Frame, { frame, model: frames, connections, controls, renderNote: options => renderNote(card, options) }) : renderNote(card))
      }), !branchFrame && connections?.wires.length > 0 && h(WireLayer, {
        model: frames, wires: connections.wires, places: wirePlaces, dragPaint, choose: showList, selected: selectedKey,
      })),
      branchFrame && h('div', { className: 'cb-canvas-branch', 'data-native-wheel': '' },
        h('nav', { className: 'cb-canvas-trail', 'aria-label': tr('treePath') },
          h('button', { type: 'button', className: 'cb-link', 'data-canvas-home': '', onClick: returnToCanvas }, tr('canvasReturn')),
          crumbs.map(row => row === null ? h('span', { key: 'ellipsis', 'aria-hidden': true }, '…') :
            h(React.Fragment, { key: row.key }, h('span', { 'aria-hidden': true }, '›'),
            row === branchFrame.row || !branchModel.graph.nodes.has(row.key)
              ? h('span', { 'aria-current': row === branchFrame.row ? 'location' : undefined }, row.title)
              : h('button', { type: 'button', className: 'cb-link', onClick: () => focusBranch(row) }, row.title)))),
        h('div', { className: 'cb-branch-frame', ref:branchBox, style: { height: branchFrame.height } },
          h(Frame, { frame: branchFrame, model: branchModel, connections: branchConnections, controls }),
          branchConnections.wires.length > 0 && h(WireLayer, { model: branchModel, wires: branchConnections.wires,
            places: branchPlaces, dragPaint, choose: showList, selected: selectedKey }))),
      frames && h('svg', { className:'cb-canvas-preview', 'aria-hidden':true },
        h('defs', null, h(ArrowMarker, { id:previewMarker })),
        h('path', { ref:previewLine, 'data-canvas-preview':'', markerEnd:editing.directed ? 'url(#' + previewMarker + ')' : undefined })),
      frames && editing.list && h(RelationList, { graph:frames.graph, editing, locate, dismiss:dismissList }),
      frames && editing.choices && h(PortChoices, { graph:frames.graph, editing }),
      placing && h('div',{className:'cb-canvas-prompt',role:'status','data-native-wheel':''},tr('canvasPlace'),' ',
        h('button',{type:'button',className:'cb-link',onClick:() => setPlacing(null)},tr('cancel')))),
      frames && finding && h(CanvasFinder, { nodes: frames.graph.nodes, onFinish: row => {
        setFinding(false)
        if (row) locate(row)
        else surface.current.closest('.cb-root')?.querySelector('[data-canvas-tools-toggle]')?.focus({ preventScroll: true })
      } }),
      frames && (editing.pending || editing.notice || editing.canUndo) && h('div', { className:'cb-canvas-prompt cb-relation-status', role:'status' },
        h('span', { ref:sourceLabel, 'data-link-source':editing.pending?.key }, editing.pending ? tr(editing.directed ? 'netLinking' : 'netUndirectedLinking').replace('{title}', () => nodePath(editing.pending)) : editing.notice),
        editing.pending && h('button', { type:'button', className:'cb-link', onClick:editing.cancel }, tr('cancel')),
        editing.canUndo && h('button', { type:'button', className:'cb-link', 'data-canvas-undo':'', onClick:editing.undo }, tr('undo'))),
      h('div',{className:'cb-canvas-tools', id:toolsId, popover:'auto', role:'group', 'aria-label':tr('canvasTools'),
        ref:toolbar,'data-native-wheel':''},
        frames && h(React.Fragment, null,
          h('button', { type:'button', className:'cb-btn', 'aria-haspopup':'dialog', onClick:() => {
            toolbar.current.hidePopover()
            editing.close()
            setFinding(true)
          } }, tr('canvasFind')),
          h('button', { type:'button', className:'cb-btn', 'data-canvas-all-links':'', 'aria-pressed':!editing.all,
            disabled:!selected && editing.all, onClick:() => editing.setAll(!editing.all) }, tr('canvasSelectionLinks')),
          h('button', { type:'button', className:'cb-btn', 'data-canvas-links':'', 'aria-expanded':editing.list === 'all',
            onClick:e => { toolbar.current.hidePopover(); editing.list === 'all' ? dismissList() : showList(null, e.currentTarget) } }, tr('netLinks')),
          h('label', { className:'cb-mode-choice' }, tr('netMode'), h('select', { value:editing.directed ? 'directed' : 'undirected', 'data-canvas-mode':'',
            'aria-label':tr('netMode'), title:tr(editing.supports ? 'netMode' : 'netUpdateHost'), disabled:!editing.supports,
            onChange:e => { editing.cancel(); editing.setDirected(e.target.value === 'directed') } },
            h('option', {value:'directed'}, tr('netDirected')), h('option', {value:'undirected'}, tr('netUndirected')))),
          selected?.hasChildren && selected.key !== branchFrame?.row.key && h('button', {
            type:'button', className:'cb-btn', 'data-canvas-focus':selected.key,
            onClick:() => { toolbar.current.hidePopover(); focusBranch(selected) },
          }, tr('canvasFocusBranch').replace('{title}', () => selected.title)),
          selected && h('button', { type:'button', className:'cb-btn', 'data-canvas-add-child':'',
            disabled: !selected.writable || !controller.mayWriteCard(selected.endpoint.cardId, 'createNode'),
            onClick:() => { toolbar.current.hidePopover(); openOutline(selected.endpoint, true) } }, tr('treeAddChild'))),
        !branchFrame && h('div', {className:'cb-canvas-zoom'},
        h('button',{type:'button',className:'cb-btn',onClick:() => { toolbar.current.hidePopover(); fit() }},tr('canvasFit')),
        h('button',{type:'button',className:'cb-btn','aria-label':tr('canvasZoomOut'),onClick:()=>zoom(1/1.25)},'−'),
        h('span',{ref:zoomLabel}, Math.round(camera.current.scale * 100) + '%'),
        h('button',{type:'button',className:'cb-btn','aria-label':tr('canvasZoomIn'),onClick:()=>zoom(1.25)},'+'))))
  }
}
