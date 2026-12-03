/** Track one captured canvas gesture. Pointer moves paint once per frame. */
export function trackCanvasGesture(event, target, { paint, finish, cancel }) {
  const win = target.ownerDocument.defaultView
  const pointer = event.pointerId
  const startX = event.clientX, startY = event.clientY
  let x = startX, y = startY, moved = false, frame = 0, closed = false
  function update(e) {
    x = e.clientX
    y = e.clientY
    if (Math.hypot(x - startX, y - startY) >= 5) moved = true
  }
  function move(e) {
    if (e.pointerId !== pointer) return
    update(e)
    if (moved && paint && !frame) frame = win.requestAnimationFrame(() => {
      frame = 0
      paint(x - startX, y - startY)
    })
  }
  function cleanup() {
    closed = true
    if (frame) win.cancelAnimationFrame(frame)
    target.removeEventListener('lostpointercapture', interrupted)
    target.removeEventListener('touchstart', claimTouch, true)
    win.removeEventListener('pointermove', move)
    win.removeEventListener('pointerup', up)
    win.removeEventListener('pointercancel', interrupted)
    win.removeEventListener('keydown', escape, true)
    win.removeEventListener('blur', stop)
    if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer)
  }
  function stop() {
    if (closed) return
    cleanup()
    cancel()
  }
  function up(e) {
    if (e.pointerId !== pointer) return
    update(e)
    cleanup()
    finish(x - startX, y - startY, moved)
  }
  function interrupted(e) { if (e.pointerId === pointer) stop() }
  function escape(e) {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    stop()
  }
  // Claim only this touch sequence on the grip/ground, preserving later taps.
  function claimTouch(e) { if (e.touches.length === 1 && e.cancelable) e.preventDefault() }
  if (event.pointerType === 'touch') target.addEventListener('touchstart', claimTouch, { capture: true, passive: false, once: true })
  target.setPointerCapture(pointer)
  target.addEventListener('lostpointercapture', interrupted)
  win.addEventListener('pointermove', move, { passive: true })
  win.addEventListener('pointerup', up)
  win.addEventListener('pointercancel', interrupted)
  win.addEventListener('keydown', escape, true)
  win.addEventListener('blur', stop)
  return stop
}

// Both halves of the two-click gesture and a captured drag use viewport
// coordinates. Read the live port on paint so zooms and incoming card moves
// cannot leave the draft attached to an old world position.
export function createLinkPreview(pathRef) {
  let origin, target, pointer, frame
  function highlight(port) {
    if (target === port) return
    target?.removeAttribute('data-link-target')
    target = port
    target?.setAttribute('data-link-target', '')
  }
  function paint() {
    frame = undefined
    const path = pathRef.current
    if (!origin?.isConnected || !path || !pointer) return
    const svg = path.ownerSVGElement.getBoundingClientRect()
    const box = origin.getBoundingClientRect()
    const x = box.x + box.width / 2 - svg.x, y = box.y + box.height / 2 - svg.y
    path.setAttribute('d', `M ${x} ${y} L ${pointer.x - svg.x} ${pointer.y - svg.y}`)
    const port = origin.ownerDocument.elementFromPoint(pointer.x, pointer.y)?.closest('[data-port]')
    highlight(port && port !== origin && origin.closest('.cb-free-canvas').contains(port) &&
      port.getAttribute('aria-disabled') !== 'true' ? port : null)
  }
  function repaint() {
    if (origin && frame === undefined) frame = requestAnimationFrame(paint)
  }
  function point(port, x, y) {
    origin = port
    pointer = { x, y }
    repaint()
  }
  function clear() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    origin = pointer = null
    highlight(null)
    pathRef.current?.removeAttribute('d')
  }
  return { point, clear, repaint }
}
