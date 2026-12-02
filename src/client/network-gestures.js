/** The canvas owns only its title grips and ports. Content keeps native
 * scrolling. A secondary mouse down can arrive during primary capture. */
export function watchNetworkPointers(map, handlers) {
  let drag, frame = 0, latest, skipContext = false, suppressClick = false
  const abort = new AbortController()
  const listen = (target, type, fn, capture = false) =>
    target.addEventListener(type, fn, { signal: abort.signal, capture })
  const local = event => {
    const bounds = map.getBoundingClientRect()
    return { x: event.clientX - bounds.x, y: event.clientY - bounds.y }
  }
  function release() {
    cancelAnimationFrame(frame)
    frame = 0
    if (drag?.handle.hasPointerCapture(drag.pointer)) drag.handle.releasePointerCapture(drag.pointer)
    drag = null
  }
  function paint() {
    frame = 0
    if (drag?.type === 'move') {
      if (drag.moved) handlers.current.move(drag.id, latest.x - drag.start.x, latest.y - drag.start.y, drag.origin, false)
    } else if (drag?.moved || handlers.current.pending()) {
      handlers.current.preview(drag?.moved ? drag.id : undefined, latest)
    }
  }
  function cancel() {
    if (drag) suppressClick = true
    release()
    handlers.current.cancel()
  }
  listen(map, 'pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    suppressClick = false
    const handle = event.target.closest('[data-port], [data-grip]')
    if (!handle || handle.disabled || handle.getAttribute('aria-disabled') === 'true') return
    const id = handle.dataset.grip || handlers.current.pending() || handle.dataset.port
    drag = { handle, id, pointer: event.pointerId, start: local(event), moved: false,
      type: handle.dataset.grip ? 'move' : 'wire', origin: handlers.current.origin(id) }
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
    if (done.type === 'move') {
      handlers.current.move(done.id, point.x - done.start.x, point.y - done.start.y, done.origin, true)
      return
    }
    const target = map.ownerDocument.elementFromPoint(event.clientX, event.clientY)?.closest('[data-network-row]')
    if (target && map.contains(target)) handlers.current.connect(done.id, target.dataset.networkRow)
    else handlers.current.cancel()
  })
  listen(map, 'pointercancel', cancel)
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
  return () => { abort.abort(); release() }
}
