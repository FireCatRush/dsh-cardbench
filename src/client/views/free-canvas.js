import { trackCanvasGesture } from '../canvas-gesture.js'

const cardWidth = 244, cardHeight = 166, gap = 22
const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const byCreation = (a, b) => (a.order || 0) - (b.order || 0) ||
  (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id)

// A card keeps its original grid slot even after somebody moves or archives its neighbours.
function layout(cards, positions) {
  const placed = new Map(positions.map(p => [p.id, p]))
  return new Map(cards.slice().sort(byCreation).map((card, i) => [card.id, placed.get(card.id) || {
    id: card.id, x: gap + (i % 3) * (cardWidth + gap), y: gap + Math.floor(i / 3) * (cardHeight + gap), rev: 0, z: 0,
  }]))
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
  return function FreeCanvas({ cards, visible, renderNote, scope }) {
    const positions = controller.useStore(state => state.positions)
    const places = React.useMemo(() => layout(cards, positions), [cards, positions])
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
    const visibleKey = React.useMemo(() => visible.map(card => card.id).sort().join('|'), [visible])
    function displayCamera(next, save = false) {
      camera.current = next
      world.current.style.transform = 'translate(' + next.x + 'px,' + next.y + 'px) scale(' + next.scale + ')'
      zoomLabel.current.textContent = Math.round(next.scale * 100) + '%'
      if (save) {
        try { window.sessionStorage.setItem(cameraKey(scope), JSON.stringify(next)) } catch { /* In-memory pan and zoom. */ }
      }
    }
    function fit() {
      const w = surface.current.clientWidth, height = surface.current.clientHeight
      let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
      for (const card of visible) {
        const { x, y } = places.get(card.id)
        left = Math.min(left,x); right = Math.max(right,x + cardWidth)
        top = Math.min(top,y); bottom = Math.max(bottom,y + cardHeight)
      }
      const scale = Math.max(.00001, Math.min(1, (w - 32) / (right - left), (height - 68) / (bottom - top)))
      displayCamera({ x:(w - (right - left) * scale) / 2 - left * scale,
        y:(height - 36 - (bottom - top) * scale) / 2 - top * scale, scale }, true)
    }
    function zoom(factor) {
      const { x, y, scale } = camera.current
      const centerX = surface.current.clientWidth / 2, centerY = surface.current.clientHeight / 2
      const next = Math.max(.025, Math.min(3, scale * factor))
      displayCamera({ x:centerX - (centerX - x) * next / scale, y:centerY - (centerY - y) * next / scale, scale:next }, true)
    }
    React.useLayoutEffect(() => {
      displayCamera(camera.current)
      return () => gesture.current?.()
    }, [])
    React.useLayoutEffect(() => {
      setPlacing(null)
      const { x, y, scale } = camera.current
      const { clientWidth:w, clientHeight:height } = surface.current
      if (w && height && !visible.some(card => {
        const p = places.get(card.id)
        return p.x * scale + x < w && (p.x + cardWidth) * scale + x > 0 &&
          p.y * scale + y < height && (p.y + cardHeight) * scale + y > 0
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
          if (!all.some(p => Math.abs(p.x - px) < cardWidth + 6 && Math.abs(p.y - py) < cardHeight + 6)) return { x:px, y:py }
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
      if (placing || !e.isPrimary || e.button !== 0) return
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
        } else displayCamera({ ...from, x:from.x + dx, y:from.y + dy })
      }
      function clear() {
        gesture.current = null
        if (slot) { delete slot.dataset.held; slot.style.removeProperty('transform') }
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
      if (e.target.closest('.cb-canvas-tools, .cb-canvas-prompt')) return
      if (placing) {
        e.stopPropagation()
        if (e.target.closest('.cb-drag-handle')?.closest('[data-canvas-id]')?.dataset.canvasId !== placing.id) {
          const box = surface.current.getBoundingClientRect(), view = camera.current
          const target = e.target.getBoundingClientRect()
          const x = e.detail ? e.clientX : target.left + target.width / 2
          const y = e.detail ? e.clientY : target.top + target.height / 2
          void move(placing, (x - box.left - view.x) / view.scale - cardWidth / 2,
            (y - box.top - view.y) / view.scale - 24)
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
    function onKey(e) {
      if (e.key === 'Escape' && placing) { e.preventDefault(); e.stopPropagation(); setPlacing(null); return }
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
    return h('div',{ className:'cb-free-canvas', ref:surface, tabIndex:0, role:'region', 'aria-label':tr('canvasView'),
      onPointerDown, onKeyDown:onKey, onFocusCapture:e => { if (e.target.matches(':focus-visible')) reveal(e.target) },
      onClickCapture:onClick, 'data-placing':placing ? '' : undefined },
      h('div',{className:'cb-canvas-ground', 'aria-hidden':true}),
      h('div',{className:'cb-canvas-world', ref:world}, drawOrder.map(card => {
        const saved = places.get(card.id), preview = pending.get(card.id)
        const p = preview?.rev === saved.rev ? preview : saved
        return h('div',{key:card.id, className:'cb-canvas-slot','data-canvas-id':card.id,
          style:{ left:p.x, top:p.y, width:cardWidth,height:cardHeight }},renderNote(card))
      })),
      placing && h('div',{className:'cb-canvas-prompt',role:'status'},tr('canvasPlace'),' ',
        h('button',{type:'button',className:'cb-link',onClick:() => setPlacing(null)},tr('cancel'))),
      h('div',{className:'cb-canvas-tools'},
        h('button',{type:'button',className:'cb-btn',onClick:fit},tr('canvasFit')),
        h('button',{type:'button',className:'cb-btn','aria-label':tr('canvasZoomOut'),onClick:()=>zoom(1/1.25)},'−'),
        h('span',{ref:zoomLabel}),
        h('button',{type:'button',className:'cb-btn','aria-label':tr('canvasZoomIn'),onClick:()=>zoom(1.25)},'+')))
  }
}
