import { viewportPoint, watchCanvasWheel, worldPoint } from './canvas-camera.js'

/** Title grips and ports accept touch. Touching the background keeps native page scrolling. */
export function watchNetworkPointers(map, handlers, camera) {
  let drag, frame = 0, latest, skipContext = false, suppressClick = false
  const abort = new AbortController()
  const listen = (target, type, fn, capture = false) =>
    target.addEventListener(type, fn, { signal: abort.signal, capture })
  const local = event => viewportPoint(map, event)
  const stopWheel = watchCanvasWheel(map, (factor, point) => handlers.current.zoom(factor, point), () => Boolean(drag))
  function position(done, point, commit) {
    const dx = point.x - done.start.x, dy = point.y - done.start.y
    if (done.type === 'pan') {
      handlers.current.displayCamera({ ...done.origin, x: done.origin.x + dx, y: done.origin.y + dy })
    } else {
      handlers.current.move(done.id, dx / camera.current.scale, dy / camera.current.scale, done.origin, commit)
    }
  }
  function release() {
    cancelAnimationFrame(frame)
    frame = 0
    const held = drag
    drag = null
    if (held?.type === 'pan') delete map.dataset.panning
    if (held?.handle.hasPointerCapture(held.pointer)) held.handle.releasePointerCapture(held.pointer)
  }
  function paint() {
    frame = 0
    if (drag && drag.type !== 'wire') {
      if (drag.moved) position(drag, latest, false)
    } else if (drag?.moved || handlers.current.pending()) {
      handlers.current.preview(drag?.moved ? drag.id : undefined, worldPoint(camera.current, latest))
    }
  }
  function cancel() {
    if (drag?.type === 'pan') handlers.current.displayCamera(drag.origin)
    if (drag) suppressClick = true
    release()
    handlers.current.cancel()
  }
  listen(map, 'pointerdown', event => {
    if (drag || !event.isPrimary || event.button !== 0) return
    suppressClick = false
    const background = event.target === map || event.target.classList.contains('cb-network-world')
    const pan = background && event.pointerType === 'mouse' && !handlers.current.pending()
    const handle = pan ? map : event.target.closest('[data-port], [data-grip]')
    if (!handle || handle.disabled || handle.getAttribute('aria-disabled') === 'true') return
    const id = pan ? null : handle.dataset.grip || handlers.current.pending() || handle.dataset.port
    drag = { handle, id, pointer: event.pointerId, start: local(event), moved: false,
      type: pan ? 'pan' : handle.dataset.grip ? 'move' : 'wire', origin: pan ? camera.current : handlers.current.origin(id) }
    if (pan) { event.preventDefault(); map.dataset.panning = '' }
    handle.setPointerCapture(event.pointerId)
  })
  listen(map, 'pointermove', event => {
    if (drag && drag.pointer !== event.pointerId) return
    latest = local(event)
    if (drag && !drag.moved) drag.moved = Math.hypot(latest.x - drag.start.x, latest.y - drag.start.y) >= 5
    if ((!drag?.moved && !handlers.current.pending()) || frame) return
    frame = requestAnimationFrame(paint)
  })
  listen(map, 'pointerup', event => {
    if (!drag || drag.pointer !== event.pointerId) return
    const done = drag
    release()
    if (!done.moved) return
    suppressClick = true
    const point = local(event)
    if (done.type !== 'wire') {
      position(done, point, true)
      return
    }
    const target = map.ownerDocument.elementFromPoint(event.clientX, event.clientY)?.closest('[data-network-row]')
    if (target && map.contains(target)) handlers.current.connect(done.id, target.dataset.networkRow)
    else handlers.current.cancel()
  })
  listen(map, 'pointercancel', cancel)
  listen(map.ownerDocument.defaultView, 'blur', () => { if (drag) cancel() })
  listen(map, 'lostpointercapture', event => { if (drag?.pointer === event.pointerId) cancel() })
  listen(map, 'mousedown', event => {
    if (event.button !== 2) return
    skipContext = Boolean(drag?.type === 'wire' || handlers.current.pending())
    if (skipContext) { event.preventDefault(); cancel() }
  }, true)
  listen(map, 'click', event => {
    if (suppressClick && event.detail) {
      suppressClick = false
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, true)
  listen(map, 'contextmenu', event => {
    event.preventDefault()
    if (skipContext) { skipContext = false; return }
    if (drag?.type === 'wire' || handlers.current.pending()) { cancel(); return }
    if (!drag) handlers.current.context(event)
  })
  listen(map.ownerDocument, 'keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && (drag || handlers.current.pending())) {
      event.preventDefault()
      cancel()
    }
  })
  return () => { abort.abort(); stopWheel(); release() }
}
