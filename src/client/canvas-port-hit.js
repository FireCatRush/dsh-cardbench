// Cache mounted port rectangles in viewport-relative rows. Pointer moves only
// inspect nearby rows, even when "fit" shows the whole board at once.
export function createPortHitTest(surface) {
  let buckets
  const band = 64
  function measure(stage, bounds) {
    buckets = new Map()
    for (const port of stage.querySelectorAll('[data-port]')) {
      const box = port.getBoundingClientRect()
      if (!box.width || !box.height) continue
      const x = box.x + box.width / 2 - bounds.x, y = box.y + box.height / 2 - bounds.y
      const item = { port, x, y, w:box.width, h:box.height }
      const radius = Math.max(44, box.height) / 2
      for (let k = Math.floor((y-radius)/band); k <= Math.floor((y+radius)/band); k++) {
        if (!buckets.has(k)) buckets.set(k, [])
        buckets.get(k).push(item)
      }
    }
  }
  function at(clientX, clientY, pointerType, source) {
    const stage = surface.current
    if (!stage) return []
    const doc = stage.ownerDocument
    const face = doc.elementFromPoint(clientX, clientY)
    if (!stage.contains(face) || face.closest('.cb-canvas-proxies, .cb-canvas-prompt, dialog, nav')) return []
    // Preserve other controls when the user has yet to choose a source.
    if (!source && face.closest('button, input, a, select') && !face.closest('[data-port]')) return []
    const bounds = stage.getBoundingClientRect()
    if (!buckets) measure(stage, bounds)
    const x = clientX - bounds.x, y = clientY - bounds.y
    const minimum = pointerType === 'touch' || doc.defaultView.matchMedia('(pointer: coarse)').matches ? 44 : 24
    const slot = face.closest('[data-canvas-id]')
    const matches = []
    for (const item of buckets.get(Math.floor(y/band)) || []) {
      const p = item.port
      if (p.dataset.port === source || p.getAttribute('aria-disabled') === 'true' ||
          Math.abs(x-item.x) > Math.max(minimum,item.w)/2 || Math.abs(y-item.y) > Math.max(minimum,item.h)/2 ||
          (slot && !slot.contains(p))) continue
      // An overlapping card or dialog may cover the anchor while exposing a
      // sliver of its enlarged hit area. Only offer visible endpoints.
      const cx = Math.max(bounds.left + 1, Math.min(bounds.right - 1, bounds.left + item.x))
      const cy = Math.max(bounds.top + 1, Math.min(bounds.bottom - 1, bounds.top + item.y))
      if (doc.elementFromPoint(cx, cy)?.closest('[data-port]') === p) matches.push(p)
    }
    return matches
  }
  return { at, invalidate() { buckets = undefined } }
}
