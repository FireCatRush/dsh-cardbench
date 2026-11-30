/**
 * One pointer gesture. Keep its preview and hover target outside React.
 * Capturing on the handle allows touch and pen input to leave its bounds.
 */
export function startCardDrag(event, onDrop) {
  if (!event.isPrimary || event.button !== 0) return
  const handle = event.currentTarget
  const source = handle.closest('[data-cb-card]')
  const surface = source?.closest('[data-cb-arrangement]')
  const panel = surface?.closest('.cb-root')
  if (!panel) return
  const doc = handle.ownerDocument
  const win = doc.defaultView
  const id = event.pointerId
  // Chromium can treat the tap after a reordered touch target as the end of
  // a scrolling gesture. Claim just the original grip's single-finger touch.
  function claimTouch(e) {
    if (e.touches.length === 1 && e.cancelable) e.preventDefault()
  }
  const originX = event.clientX
  const originY = event.clientY
  let x = originX
  let y = originY
  let ghost = null
  let target = null
  let frame = 0
  let closed = false
  let scroller = surface
  while (scroller.parentElement && !/(auto|scroll)/.test(
    win.getComputedStyle(scroller).overflowX + win.getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement
  }

  function hit() {
    const card = doc.elementFromPoint(x, y)?.closest('[data-cb-card]')
    return card?.closest('[data-cb-arrangement]') === surface ? card : null
  }

  function highlight(next) {
    if (target === next) return
    target?.removeAttribute('data-cb-drop')
    target = next
    if (target && target !== source) {
      const after = Boolean(source.compareDocumentPosition(target) & win.Node.DOCUMENT_POSITION_FOLLOWING)
      target.dataset.cbDrop = after ? 'after' : 'before'
    }
  }

  function edgeSpeed(pos, low, high) {
    if (pos < low || pos > high) return 0
    const edge = Math.min(48, (high - low) / 4)
    if (pos < low + edge) return -Math.ceil((low + edge - pos) / edge * 12)
    if (pos > high - edge) return Math.ceil((pos - high + edge) / edge * 12)
    return 0
  }

  function paint() {
    frame = 0
    if (!source.isConnected || source.closest('[data-cb-arrangement]') !== surface) return cancel()
    if (!ghost) {
      if (Math.hypot(x - originX, y - originY) < 5) return
      const bounds = source.getBoundingClientRect()
      const panelBounds = panel.getBoundingClientRect()
      ghost = source.cloneNode(true)
      ghost.inert = true
      ghost.setAttribute('aria-hidden', 'true')
      ghost.removeAttribute('data-cb-card')
      ghost.classList.add('cb-drag-preview')
      Object.assign(ghost.style, {
        left: (bounds.left - panelBounds.left - panel.clientLeft + panel.scrollLeft) + 'px',
        top: (bounds.top - panelBounds.top - panel.clientTop + panel.scrollTop) + 'px',
        width: bounds.width + 'px', height: bounds.height + 'px',
      })
      panel.appendChild(ghost)
      source.dataset.cbDragging = ''
    }
    ghost.style.transform = 'translate3d(' + (x - originX) + 'px,' + (y - originY) + 'px,0)'
    highlight(hit())
    const rect = scroller.getBoundingClientRect()
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return
    const dx = edgeSpeed(x, rect.left, rect.right)
    const dy = edgeSpeed(y, rect.top, rect.bottom)
    const left = scroller.scrollLeft, top = scroller.scrollTop
    if (dx || dy) scroller.scrollBy(dx, dy)
    if (left !== scroller.scrollLeft || top !== scroller.scrollTop) schedule()
  }
  function schedule() {
    if (!frame) frame = win.requestAnimationFrame(paint)
  }
  function move(e) {
    if (e.pointerId !== id) return
    x = e.clientX
    y = e.clientY
    schedule()
  }
  function cancel() {
    if (closed) return
    closed = true
    win.cancelAnimationFrame(frame)
    win.removeEventListener('pointermove', move)
    win.removeEventListener('pointerup', end)
    win.removeEventListener('pointercancel', interrupt)
    win.removeEventListener('keydown', escape, true)
    win.removeEventListener('blur', cancel)
    handle.removeEventListener('lostpointercapture', interrupt)
    handle.removeEventListener('touchstart', claimTouch, true)
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id)
    highlight(null)
    ghost?.remove()
    source.removeAttribute('data-cb-dragging')
  }
  function end(e) {
    if (e.pointerId !== id) return
    x = e.clientX
    y = e.clientY
    const moved = Math.hypot(x - originX, y - originY) >= 5 || ghost !== null
    const targetId = moved && source.isConnected && hit()?.dataset.cbCard
    cancel()
    if (targetId) onDrop(targetId)
  }
  function interrupt(e) { if (e.pointerId === id) cancel() }
  function escape(e) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
  }
  handle.setPointerCapture(id)
  if (event.pointerType === 'touch') {
    handle.addEventListener('touchstart', claimTouch, { capture: true, passive: false, once: true })
  }
  win.addEventListener('pointermove', move, { passive: true })
  win.addEventListener('pointerup', end)
  win.addEventListener('pointercancel', interrupt)
  win.addEventListener('keydown', escape, true)
  win.addEventListener('blur', cancel)
  handle.addEventListener('lostpointercapture', interrupt)
  return cancel
}
