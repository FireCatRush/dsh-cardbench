const widthKey = 'dsh-cardbench.primary-width.v1'
const initialWidth = 65
const minWidth = 40
const maxWidth = 80

function boundedWidth(value) {
  return Math.min(maxWidth, Math.max(minWidth, Math.round(value)))
}

function readWidth() {
  try {
    const saved = window.localStorage.getItem(widthKey)
    if (saved && /^\d+$/.test(saved)) return boundedWidth(Number(saved))
  } catch { /* Storage may be unavailable in an embedded view. */ }
  return initialWidth
}

function saveWidth(width) {
  try { window.localStorage.setItem(widthKey, String(width)) } catch { /* Use the in-memory value. */ }
}

export function createSplitResizer(React) {
  return function SplitResizer({ label, controls }) {
    const [width, setWidth] = React.useState(readWidth)
    const handle = React.useRef(null)
    const endDrag = React.useRef(null)

    React.useLayoutEffect(() => {
      handle.current.parentElement.style.setProperty('--cb-primary-width', width + '%')
    }, [width])

    React.useEffect(() => () => endDrag.current?.(), [])

    function beginDrag(event) {
      if (!event.isPrimary || event.button !== 0 || endDrag.current) return
      const bar = event.currentTarget
      const parent = bar.parentElement
      const win = bar.ownerDocument.defaultView
      const span = parent.getBoundingClientRect().width
      if (!span) return
      const direction = win.getComputedStyle(parent).direction === 'rtl' ? -1 : 1
      const startX = event.clientX
      const pointerId = event.pointerId
      let next = width
      let displayed = width
      let frame = null
      const percentageAt = x => boundedWidth(width + direction * (x - startX) * 100 / span)

      function preview(value) {
        if (value === displayed) return
        displayed = value
        parent.style.setProperty('--cb-primary-width', value + '%')
        bar.setAttribute('aria-valuenow', String(value))
        bar.setAttribute('aria-valuetext', value + '%')
      }

      function move(e) {
        if (e.pointerId !== pointerId) return
        next = percentageAt(e.clientX)
        if (frame !== null) return
        frame = win.requestAnimationFrame(() => {
          frame = null
          preview(next)
        })
      }
      function cleanup() {
        endDrag.current = null
        if (frame !== null) win.cancelAnimationFrame(frame)
        win.removeEventListener('pointermove', move)
        win.removeEventListener('pointerup', finish)
        win.removeEventListener('pointercancel', interrupted)
        win.removeEventListener('blur', cancel)
        win.removeEventListener('keydown', escape, true)
        bar.removeEventListener('lostpointercapture', interrupted)
        if (bar.hasPointerCapture(pointerId)) bar.releasePointerCapture(pointerId)
        bar.removeAttribute('data-dragging')
      }
      function cancel() {
        cleanup()
        preview(width)
      }
      function interrupted(e) {
        if (e.pointerId === pointerId) cancel()
      }
      function escape(e) {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        cancel()
      }
      function finish(e) {
        if (e.pointerId !== pointerId) return
        if (!bar.getClientRects().length) return cancel()
        const final = percentageAt(e.clientX)
        cleanup()
        preview(final)
        setWidth(final)
        if (final !== width) saveWidth(final)
      }

      event.preventDefault()
      bar.focus({ preventScroll: true })
      bar.setPointerCapture(pointerId)
      bar.setAttribute('data-dragging', '')
      endDrag.current = cleanup
      win.addEventListener('pointermove', move)
      win.addEventListener('pointerup', finish)
      win.addEventListener('pointercancel', interrupted)
      win.addEventListener('blur', cancel)
      win.addEventListener('keydown', escape, true)
      bar.addEventListener('lostpointercapture', interrupted)
    }

    function keyDown(event) {
      if (endDrag.current) return
      const direction = window.getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1
      const step = direction * 5
      const sizes = { Home: minWidth, End: maxWidth, ArrowLeft: width - step, ArrowRight: width + step }
      if (!Object.hasOwn(sizes, event.key)) return
      event.preventDefault()
      event.stopPropagation()
      const next = boundedWidth(sizes[event.key])
      setWidth(next)
      saveWidth(next)
    }

    return React.createElement('div', {
      ref: handle, className: 'cb-split-resizer', role: 'separator', tabIndex: 0, title: label,
      'aria-label': label, 'aria-controls': controls, 'aria-orientation': 'vertical',
      'aria-valuemin': minWidth, 'aria-valuemax': maxWidth, 'aria-valuenow': width,
      'aria-valuetext': width + '%', onPointerDown: beginDrag, onKeyDown: keyDown,
      onDoubleClick() { setWidth(initialWidth); saveWidth(initialWidth) },
    })
  }
}
