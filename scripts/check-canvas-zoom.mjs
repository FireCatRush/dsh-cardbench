import assert from 'node:assert/strict'
import { viewportPoint, watchCanvasWheel, worldPoint, zoomAt } from '../src/client/canvas-camera.js'

export function checkCanvasZoom() {
  const viewport = new EventTarget(), win = new EventTarget()
  Object.assign(win, { setTimeout, clearTimeout })
  Object.assign(viewport, {
    clientLeft: 2, clientTop: 1, clientHeight: 400, ownerDocument: { defaultView: win },
    getBoundingClientRect: () => ({ left: 15, top: 30 }), closest: () => null,
  })
  const point = { clientX: 120, clientY: 210 }
  const anchor = viewportPoint(viewport, point)
  assert.deepEqual(anchor, { x: 103, y: 179 })
  const camera = { x: -280, y: 115, scale: .75 }
  const before = worldPoint(camera, anchor)
  const after = zoomAt(camera, anchor, 4 / 3, .25)
  assert.deepEqual(worldPoint(after, anchor), before)
  assert.equal(zoomAt(camera, anchor, 100, .25).scale, 3)
  assert.equal(zoomAt(camera, anchor, .0001, .25).scale, .25)
  const fitted = { x: 0, y: 0, scale: .001 }
  assert.equal(zoomAt(fitted, anchor, .5, .025), fitted)

  const ticks = []
  let busy = false, saves = 0
  const stop = watchCanvasWheel(viewport, (factor, at) => ticks.push({ factor, at }), () => busy, () => { saves++ })
  function wheel(deltaY, deltaMode = 0, deltaX = 0, extra) {
    const event = Object.assign(new Event('wheel', { cancelable: true }), point, { deltaX, deltaY, deltaMode }, extra)
    viewport.dispatchEvent(event)
    return event.defaultPrevented
  }
  assert(wheel(-16))
  assert(wheel(-1, 1))
  assert.deepEqual(ticks[0], ticks[1])
  assert.deepEqual(ticks[0].at, anchor)
  assert(wheel(1, 2))
  assert(wheel(10000))
  assert.deepEqual(ticks[2], ticks[3])
  assert(ticks[0].factor > 1 && ticks[2].factor < 1)
  assert(!wheel(0, 0, 10))
  assert(!wheel(2, 0, 20))
  assert(!wheel(10, 0, 0, { shiftKey: true }))
  busy = true
  assert(wheel(-20))
  assert.equal(ticks.length, 4)
  win.dispatchEvent(new Event('pagehide'))
  assert.equal(saves, 1)
  busy = false
  assert(wheel(1))
  stop()
  assert.equal(saves, 2)
  assert(!wheel(10))
  win.dispatchEvent(new Event('pagehide'))
  assert.equal(saves, 2)
}
