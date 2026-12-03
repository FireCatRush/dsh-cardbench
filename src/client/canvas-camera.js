// Camera offsets are measured in viewport CSS pixels. Cards and paths stay in world coordinates.
export function viewportPoint(viewport, event) {
  const bounds = viewport.getBoundingClientRect()
  return { x: event.clientX - bounds.left - viewport.clientLeft, y: event.clientY - bounds.top - viewport.clientTop }
}

export function worldPoint(camera, point) {
  return { x: (point.x - camera.x) / camera.scale, y: (point.y - camera.y) / camera.scale }
}

// Round outwards so small camera movements need only transform the world.
// The padding is in screen pixels, including when the board is zoomed out.
export function rootRenderBounds(camera, width, height) {
  const padding = 96, tile = 128
  const step = camera.scale * tile
  return {
    left: Math.floor((-camera.x - padding) / step) * tile,
    top: Math.floor((-camera.y - padding) / step) * tile,
    right: Math.ceil((width - camera.x + padding) / step) * tile,
    bottom: Math.ceil((height - camera.y + padding) / step) * tile,
  }
}

export function rootsInBounds(cards, places, bounds, pinned) {
  const mounted = cards.filter(card => {
    if (pinned.has(card.id)) return true
    const p = places.get(card.id)
    return p.x < bounds.right && p.x + p.width > bounds.left &&
      p.y < bounds.bottom && p.y + p.height > bounds.top
  })
  // At overview zoom, retain the small remainder instead of churning slots.
  return mounted.length >= cards.length * .8 ? cards : mounted
}

export function zoomAt(camera, point, factor, minScale) {
  // Fit can take a very large board below the normal lower bound.
  const scale = Math.max(Math.min(camera.scale, minScale), Math.min(3, camera.scale * factor))
  if (scale === camera.scale) return camera
  const world = worldPoint(camera, point)
  return { x: point.x - world.x * scale, y: point.y - world.y * scale, scale }
}

export function paintCamera(world, label, camera) {
  world.style.transform = 'translate(' + camera.x + 'px,' + camera.y + 'px) scale(' + camera.scale + ')'
  if (label) label.textContent = Math.round(camera.scale * 100) + '%'
}

function ownsScroll(target, viewport) {
  if (target.closest('input, textarea, select, [contenteditable="true"], [data-native-wheel]')) return true
  for (let el = target; el && el !== viewport; el = el.parentElement) {
    if (!(el.scrollHeight > el.clientHeight + 1)) continue
    if (['scroll', 'auto'].includes(getComputedStyle(el).overflowY)) return true
  }
  return false
}

export function watchCanvasWheel(viewport, zoom, busy, save) {
  const win = viewport.ownerDocument.defaultView
  let timer
  function flush() {
    if (timer === undefined) return
    win.clearTimeout(timer)
    timer = undefined
    save()
  }
  function wheel(event) {
    // Read deltaMode first. Some browsers provide different units after it is read.
    const mode = event.deltaMode, dy = event.deltaY
    if (!event.cancelable || event.defaultPrevented || !Number.isFinite(dy) || !dy || event.shiftKey ||
        Math.abs(event.deltaX) >= Math.abs(dy) || ownsScroll(event.target, viewport)) return
    event.preventDefault()
    if (busy()) return
    const unit = mode === 1 ? 16 : mode === 2 ? viewport.clientHeight : 1
    const pixels = Math.max(-240, Math.min(240, dy * unit))
    zoom(Math.exp(-pixels * .002), viewportPoint(viewport, event))
    if (save) {
      win.clearTimeout(timer)
      timer = win.setTimeout(flush, 140)
    }
  }
  viewport.addEventListener('wheel', wheel, { passive: false })
  if (save) win.addEventListener('pagehide', flush)
  return () => {
    viewport.removeEventListener('wheel', wheel)
    if (save) win.removeEventListener('pagehide', flush)
    flush()
  }
}
