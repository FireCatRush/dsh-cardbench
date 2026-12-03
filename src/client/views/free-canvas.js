import { trackCanvasGesture } from '../canvas-gesture.js'
import { paintCamera, viewportPoint, watchCanvasWheel, worldPoint, zoomAt } from '../canvas-camera.js'
import { buildCanvasFrames, canvasConnections, frameWidth as cardWidth, noteHeight as cardHeight } from '../canvas-frames.js'
import { createFrameViews } from './canvas-frames.js'

const gap = 22
const defaultFolds = new Map()
const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const byCreation = (a, b) => (a.order || 0) - (b.order || 0) ||
  (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id)

// A card keeps its original grid slot even after somebody moves or archives its neighbours.
function layout(cards, positions, defaults, frames) {
  const placed = new Map(positions.map(p => [p.id, p]))
  let top = gap, tallest = 0
  return new Map(cards.slice().sort(byCreation).map((card, i) => {
    if (i && i % 3 === 0) { top += tallest + gap; tallest = 0 }
    const height = frames?.get(card.id)?.height ?? cardHeight
    tallest = Math.max(tallest, defaults?.get(card.id)?.height ?? cardHeight)
    return [card.id, { id: card.id, x: gap + (i % 3) * (cardWidth + gap), y: top, rev: 0, z: 0,
      ...placed.get(card.id), height, width: cardWidth }]
  }))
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
  const { Frame, WireLayer, ProxyList } = createFrameViews({ React, tr })
  return function FreeCanvas({ cards, visible, renderNote, scope, onOpenNode }) {
    const positions = controller.useStore(state => state.positions)
    const threads = controller.useStore(state => state.threads)
    const edges = controller.useStore(state => state.edges)
    const [folds, setFolds] = React.useState(() => new Map())
    const [branch, setBranch] = React.useState(null)
    const [branchFolds, setBranchFolds] = React.useState(() => new Map())
    const [linksOn, setLinksOn] = React.useState(true)
    const [proxy, setProxy] = React.useState(null)
    const dragPaint = React.useRef(null), focusRequest = React.useRef(null)
    const defaults = React.useMemo(() => scope === 'active'
      ? buildCanvasFrames(cards, threads, edges, controller.getBoardTree, defaultFolds) : null, [scope, cards, threads, edges])
    const frames = React.useMemo(() => defaults && folds.size
      ? buildCanvasFrames(cards, threads, edges, controller.getBoardTree, folds) : defaults, [defaults, folds])
    const visibleIds = React.useMemo(() => new Set(visible.map(card => card.id)), [visible])
    const connections = React.useMemo(() => frames && linksOn ? canvasConnections(frames, visibleIds) : null, [frames, visibleIds, linksOn])
    const branchCard = branch && visibleIds.has(branch.cardId) && controller.findCard(branch.cardId)
    const branchModel = React.useMemo(() => branchCard
      ? buildCanvasFrames([branchCard], threads, [], controller.getBoardTree, branchFolds, branch) : null,
    [branchCard, threads, branch, branchFolds])
    const branchFrame = branchModel?.frames.get(branch?.cardId)
    const places = React.useMemo(() => layout(cards, positions, defaults?.frames, frames?.frames), [cards, positions, defaults, frames])
    const surface = React.useRef(null)
    const world = React.useRef(null)
    const zoomLabel = React.useRef(null)
    const camera = React.useRef(null)
    if (!camera.current) camera.current = readCamera(scope)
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
    const wirePlaces = React.useMemo(() => connections?.wires.length
      ? new Map(visible.map(card => [card.id, displayPlaces.get(card.id)])) : null, [connections, visible, displayPlaces])
    const visibleKey = React.useMemo(() => visible.map(card => card.id).sort().join('|'), [visible])
    function saveCamera() {
      try { window.sessionStorage.setItem(cameraKey(scope), JSON.stringify(camera.current)) } catch { /* In-memory pan and zoom. */ }
    }
    function displayCamera(next, save = false) {
      camera.current = next
      paintCamera(world.current, zoomLabel.current, next)
      if (save) saveCamera()
    }
    function fit() {
      const w = surface.current.clientWidth, height = surface.current.clientHeight
      let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
      for (const card of visible) {
        const { x, y, height } = displayPlaces.get(card.id)
        left = Math.min(left,x); right = Math.max(right,x + cardWidth)
        top = Math.min(top,y); bottom = Math.max(bottom,y + height)
      }
      const scale = Math.max(.00001, Math.min(1, (w - 32) / (right - left), (height - 68) / (bottom - top)))
      displayCamera({ x:(w - (right - left) * scale) / 2 - left * scale,
        y:(height - 36 - (bottom - top) * scale) / 2 - top * scale, scale }, true)
    }
    function zoom(factor, point) {
      const center = point || { x: surface.current.clientWidth / 2, y: surface.current.clientHeight / 2 }
      displayCamera(zoomAt(camera.current, center, factor, .025), !point)
    }
    React.useLayoutEffect(() => {
      displayCamera(camera.current)
      const stopWheel = watchCanvasWheel(surface.current, zoom, () => Boolean(gesture.current), saveCamera)
      return () => { gesture.current?.(); stopWheel() }
    }, [scope])
    React.useLayoutEffect(() => {
      setPlacing(null)
      const { x, y, scale } = camera.current
      const { clientWidth:w, clientHeight:height } = surface.current
      if (w && height && !visible.some(card => {
        const p = places.get(card.id)
        return p.x * scale + x < w && (p.x + cardWidth) * scale + x > 0 &&
          p.y * scale + y < height && (p.y + p.height) * scale + y > 0
      })) fit()
      return () => gesture.current?.()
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
    function onPointerDown(e) {
      keyboardGrip.current = null
      skipClick.current = false
      if (placing || branchFrame || !e.isPrimary || e.button !== 0) return
      const grip = e.target.closest('.cb-drag-handle')
      if (!grip && !e.target.classList.contains('cb-canvas-ground')) return
      const slot = grip?.closest('[data-canvas-id]')
      const p = slot && places.get(slot.dataset.canvasId)
      if (p && pending.has(p.id)) return
      gesture.current?.()
      const from = camera.current
      const startX = e.clientX, startY = e.clientY
      function preview(dx,dy) {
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
        paint:preview,
        finish(dx,dy,moved) {
          clear()
          // A claimed touchstart need not synthesize click. Handle taps here
          // and ignore the optional compatibility click from this sequence.
          skipClick.current = Boolean(p) || moved
          if (!moved) {
            if (p) setPlacing(p)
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
      if (e.target.closest('.cb-canvas-tools, .cb-canvas-prompt, .cb-canvas-proxies')) return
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
      const box = cardBox.width <= clip.width - 8 && cardBox.height <= clip.height - 8 ? cardBox : control.getBoundingClientRect()
      const dx = Math.max(0, clip.left + 4 - box.left) - Math.max(0, box.right - clip.right + 4)
      const dy = Math.max(0, clip.top + 4 - box.top) - Math.max(0, box.bottom - clip.bottom + 4)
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
    function focusBranch(row, origin = ['data-canvas-focus', row.key]) {
      if (!branchFrame) branchOrigin.current = origin
      setBranchFolds(new Map([[row.key, false]]))
      setProxy(null)
      setPlacing(null)
      setBranch(row.endpoint)
      requestControl('data-canvas-open', row.key)
    }
    function returnToCanvas() {
      if (branchOrigin.current) requestControl(...branchOrigin.current)
      setBranch(null)
    }
    function locate(row) {
      // Render the last stretch in a focused frame on a long imported path.
      // Expanding every ancestor would create thousands of nested DOM elements.
      if (row.depth > 5) {
        let parent = row.parent
        while (parent && !frames.graph.nodes.has(parent.key)) parent = parent.parent
        focusBranch(parent ?? row, ['data-canvas-proxy', proxy])
        requestControl('data-canvas-open', row.key)
        return
      }
      setFolds(previous => {
        const next = new Map(previous)
        for (let parent = row.parent; parent; parent = parent.parent) next.set(parent.key, false)
        return next
      })
      setProxy(null)
      // Root titles belong to the original card, child titles to the outline.
      focusRequest.current = row.node.depth === 0
        ? '[data-canvas-id="' + CSS.escape(row.endpoint.cardId) + '"] .cb-note-open'
        : '[data-canvas-open="' + CSS.escape(row.key) + '"]'
    }
    function dismissProxy() {
      if (proxy) requestControl('data-canvas-proxy', proxy)
      setProxy(null)
    }
    React.useLayoutEffect(() => {
      if (!focusRequest.current) return
      const control = surface.current.querySelector(focusRequest.current)
      focusRequest.current = null
      if (control) { control.focus({ preventScroll: true }); reveal(control) }
    })
    React.useEffect(() => {
      if (branch && !branchFrame) setBranch(null)
      if (proxy && !connections?.hidden.has(proxy)) setProxy(null)
    }, [branch, branchFrame, proxy, connections])
    const controls = {
      branchKey: branchFrame?.row.key,
      focus: focusBranch, open: onOpenNode, proxy: setProxy,
      fold(row) {
        const current = branchFrame ? branchModel : frames
        const update = branchFrame ? setBranchFolds : setFolds
        update(previous => new Map(previous).set(row.key, !current.folded.has(row.key)))
        setProxy(null)
      },
    }
    function onKey(e) {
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
    const drawOrder = visible.slice().sort((a,b) => (places.get(a.id).z || 0) - (places.get(b.id).z || 0))
    const trail = []
    for (let row = branchFrame?.row; row; row = row.parent) trail.push(row)
    trail.reverse()
    const crumbs = trail.length > 4 ? [trail[0], null, ...trail.slice(-2)] : trail
    return h('div',{ className:'cb-free-canvas', ref:surface, tabIndex:0, role:'region', 'aria-label':tr('canvasView'),
      onPointerDown, onKeyDown:onKey, onFocusCapture:e => { if (e.target.matches(':focus-visible')) reveal(e.target) },
      onClickCapture:onClick, 'data-placing':placing ? '' : undefined },
      h('div',{className:'cb-canvas-ground', 'aria-hidden':true}),
      h('div',{className:'cb-canvas-world', ref:world}, !branchFrame && drawOrder.map(card => {
        const p = displayPlaces.get(card.id)
        const frame = frames?.frames.get(card.id)
        return h('div',{key:card.id, className:'cb-canvas-slot','data-canvas-id':card.id,
          style:{ left:p.x, top:p.y, width:cardWidth,height:p.height }},
          frame ? h(Frame, { frame, model: frames, connections, controls, note: renderNote(card) }) : renderNote(card))
      }), !branchFrame && connections?.wires.length > 0 && h(WireLayer, {
        model: frames, wires: connections.wires, places: wirePlaces, dragPaint,
      })),
      branchFrame && h('div', { className: 'cb-canvas-branch', 'data-native-wheel': '' },
        h('nav', { className: 'cb-canvas-trail', 'aria-label': tr('treePath') },
          h('button', { type: 'button', className: 'cb-link', 'data-canvas-home': '', onClick: returnToCanvas }, tr('canvasReturn')),
          crumbs.map(row => row === null ? h('span', { key: 'ellipsis', 'aria-hidden': true }, '…') :
            h(React.Fragment, { key: row.key }, h('span', { 'aria-hidden': true }, '›'),
            row === branchFrame.row || !branchModel.graph.nodes.has(row.key)
              ? h('span', { 'aria-current': row === branchFrame.row ? 'location' : undefined }, row.title)
              : h('button', { type: 'button', className: 'cb-link', onClick: () => focusBranch(row) }, row.title)))),
        h('div', { className: 'cb-branch-frame', style: { height: branchFrame.height } },
          h(Frame, { frame: branchFrame, model: branchModel, controls }))),
      proxy && connections?.hidden.has(proxy) && h(ProxyList, {
        links: connections.hidden.get(proxy), locate, dismiss: dismissProxy,
      }),
      placing && h('div',{className:'cb-canvas-prompt',role:'status','data-native-wheel':''},tr('canvasPlace'),' ',
        h('button',{type:'button',className:'cb-link',onClick:() => setPlacing(null)},tr('cancel'))),
      h('div',{className:'cb-canvas-tools','data-native-wheel':'', hidden: Boolean(branchFrame)},
        frames && h('button', { type: 'button', className: 'cb-btn cb-cross-links', 'aria-pressed': linksOn,
          onClick: () => { setProxy(null); setLinksOn(!linksOn) } }, tr('canvasCrossLinks')),
        h('button',{type:'button',className:'cb-btn',onClick:fit},tr('canvasFit')),
        h('button',{type:'button',className:'cb-btn','aria-label':tr('canvasZoomOut'),onClick:()=>zoom(1/1.25)},'−'),
        h('span',{ref:zoomLabel}),
        h('button',{type:'button',className:'cb-btn','aria-label':tr('canvasZoomIn'),onClick:()=>zoom(1.25)},'+')))
  }
}
