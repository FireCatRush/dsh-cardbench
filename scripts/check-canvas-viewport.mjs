import assert from 'node:assert/strict'
import { ROUTES } from '../src/shared/protocol.js'

const button = (page, name) => page.getByRole('button', { name, exact: true })

export async function checkCanvasViewport(page, storage, board, writes) {
  const farId = 'viewport-095', farKey = farId + '/' + farId
  const slot = id => page.locator('[data-canvas-id="' + id + '"]')
  const title = key => page.locator('[data-canvas-select="' + key + '"]')
  const tools = page.locator('[data-canvas-tools-toggle]')
  const camera = page.locator('.cb-canvas-world')
  const finder = page.getByRole('dialog', { name: '查找卡片或节点' })
  const input = finder.getByRole('searchbox')
  async function find() {
    await tools.focus()
    await tools.press('Enter')
    await button(page, '查找卡片或节点').press('Enter')
    await input.waitFor()
    assert(await input.evaluate(el => el === document.activeElement))
  }
  async function focused(key) {
    await page.waitForFunction(key => document.activeElement?.dataset.canvasSelect === key, key)
    const inside = await title(key).evaluate(el => {
      const b = el.getBoundingClientRect(), s = el.closest('.cb-free-canvas').getBoundingClientRect()
      return b.top >= s.top && b.bottom <= s.bottom && b.left >= s.left && b.right <= s.right
    })
    assert(inside, 'The located title must be on screen')
    assert.equal(await title(key).getAttribute('aria-pressed'), 'true')
  }

  for (let i = 0; i < 96; i++) {
    const id = 'viewport-' + String(i).padStart(3, '0')
    storage.table('cards').put(id, { id, title: id === farId ? '无边远卡' : '视口样本 ' + i,
      kind: 'idea', status: 'active', order: 100 + i, rev: 1, createdAt: '2026-12-03', updatedAt: '2026-12-03' })
  }
  let parent = farId
  for (let i = 1; i <= 8; i++) {
    const id = 'deep-' + i
    storage.table('threads').put(id, { id, title: i === 8 ? '深层末端' : '路径 ' + i, cardId: farId, parentThreadId: parent, kind: 'idea', rev: 1 })
    parent = id
  }
  const [a, b] = ['viewport-000', 'viewport-001']
  await board.moveCard({ id: a, x: 35, y: -750, ifRev: 0 })
  await board.moveCard({ id: b, x: 35, y: 1650, ifRev: 0 })
  await board.addEdge({ a: { cardId: a, nodeId: a }, b: { cardId: b, nodeId: b }, directed: true })
  const before = writes.length
  await page.addInitScript(() => {
    localStorage.setItem('dsh-cardbench.view.v1', 'canvas')
    sessionStorage.removeItem('dsh-cardbench.canvas.camera.v1.active')
  })
  await page.reload()
  const wire = page.locator('[data-canvas-wire][data-from="' + a + '/' + a + '"]')
  await wire.waitFor({ state: 'attached' })
  for (const id of [a, b, farId]) assert.equal(await slot(id).count(), 0)
  assert(await wire.evaluate(el => {
    const hit = [...document.querySelectorAll('[data-wire]')].find(h => h.dataset.wire === el.dataset.canvasWire)
    const box = el.closest('.cb-free-canvas').getBoundingClientRect()
    for (let i = 1; i < 80; ++i) {
      const p = el.getPointAtLength(el.getTotalLength() * i / 80).matrixTransform(el.getScreenCTM())
      if (p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom) {
        return hit?.getAttribute('d') === el.getAttribute('d')
      }
    }
    return false
  }), 'A route crossing the viewport keeps its painted and selectable paths when both cards are unmounted')

  await find()
  await input.press('Escape')
  assert(await tools.evaluate(el => el === document.activeElement))
  await find()
  await input.fill('无边远卡')
  await input.press('Enter')
  await focused(farKey)
  await page.locator('[data-canvas-open="' + farKey + '"]').press('Enter')
  await button(page.getByRole('dialog'), '返回画布').press('Enter')
  await focused(farKey)
  await find()
  await input.fill('深层末端')
  await input.press('ArrowDown')
  await page.keyboard.press('Enter')
  await focused(farId + '/deep-8')
  await page.locator('[data-canvas-home]').click()

  // Filtering to zero results still provides a route to the complete logical graph.
  const query = page.locator('.cb-search-box input')
  await query.fill('没有这张卡')
  await page.waitForFunction(() => !document.querySelector('[data-canvas-id]'))
  await find()
  await input.fill('无边远卡')
  await input.press('Enter')
  await focused(farKey)
  await page.locator('.cb-canvas-filter button').first().click()
  await waitForUnmountedFar()
  await query.fill('')

  async function waitForUnmountedFar() {
    await page.waitForFunction(id => !document.querySelector('[data-canvas-id="' + id + '"]'), farId)
  }
  await find()
  await input.fill('无边远卡')
  await input.press('Enter')
  await focused(farKey)
  const port = page.locator('[data-port="' + farKey + '"]')
  await port.press('Enter')
  await tools.click()
  const zoomOut = page.locator('.cb-canvas-zoom button').nth(1)
  for (let i = 0; i < 3; i++) await zoomOut.click()
  await tools.click()
  const stage = page.locator('.cb-free-canvas')
  const bounds = await stage.boundingBox()
  const initialTransform = await camera.evaluate(el => el.style.transform)
  // Zoom around the opposite corner while a different card has keyboard focus.
  // Both the focused card and the earlier link source must survive culling.
  const another = await stage.evaluate((el, farKey) => {
    const box = el.getBoundingClientRect()
    return [...el.querySelectorAll('[data-canvas-select]')].find(button => {
      const b = button.getBoundingClientRect()
      return button.dataset.canvasSelect !== farKey && b.left >= box.left && b.right < box.left + box.width / 2 &&
        b.top >= box.top && b.bottom < box.bottom
    })?.dataset.canvasSelect
  }, farKey)
  assert(another)
  await title(another).focus()
  await page.mouse.move(bounds.x + bounds.width - 8, bounds.y + bounds.height - 8)
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -220)
  await page.waitForFunction(key => {
    const control = document.activeElement
    if (control.dataset.canvasSelect !== key) return false
    const box = control.getBoundingClientRect(), stage = control.closest('.cb-free-canvas').getBoundingClientRect()
    return box.right < stage.left || box.bottom < stage.top
  }, another)
  assert.equal(await port.getAttribute('aria-pressed'), 'true')
  // Move the camera again as fast as the native keyboard events arrive.
  await stage.focus()
  for (let i = 0; i < 24; i++) await stage.press('Shift+ArrowUp')
  assert.notEqual(await camera.evaluate(el => el.style.transform), initialTransform)
  assert.equal(await port.getAttribute('aria-pressed'), 'true')
  const shifted = await port.boundingBox()
  assert(shifted.y > bounds.y + bounds.height || shifted.y + shifted.height < bounds.y ||
    shifted.x > bounds.x + bounds.width || shifted.x + shifted.width < bounds.x)
  await stage.press('Escape')
  assert.equal(await port.getAttribute('aria-pressed'), 'false')
  assert.equal(writes.length, before, 'Locating cards, camera moves and canceling a connection only change this window')

  await find()
  await input.fill('视口样本 2')
  await input.press('Enter')
  const sourceId = 'viewport-002', sourceKey = sourceId + '/' + sourceId
  const source = page.locator('[data-port="' + sourceKey + '"]')
  await focused(sourceKey)
  await source.press('Enter')
  await find()
  await input.fill('无边远卡')
  await input.press('Enter')
  await focused(farKey)
  assert.equal(await source.getAttribute('aria-pressed'), 'true')
  await port.focus()
  async function previewFrom(selector) {
    await page.waitForFunction(selector => {
      const line = document.querySelector('[data-canvas-preview]')
      const origin = document.querySelector(selector).getBoundingClientRect()
      const target = document.activeElement.getBoundingClientRect()
      if (!line.getAttribute('d')) return false
      return [[0, origin], [line.getTotalLength(), target]].every(([length, box]) => {
        const p = line.getPointAtLength(length).matrixTransform(line.getScreenCTM())
        return Math.hypot(p.x - box.x - box.width / 2, p.y - box.y - box.height / 2) < 3
      })
    }, selector)
  }
  await previewFrom('[data-port][aria-pressed=true]')
  await query.fill('没有这张卡')
  await find()
  await input.fill('深层末端')
  await input.press('Enter')
  await focused(farId + '/deep-8')
  assert.match(await page.locator('.cb-relation-status').innerText(), /视口样本 2/)
  const deepPort = page.locator('[data-port="' + farId + '/deep-8"]')
  await deepPort.focus()
  await previewFrom('[data-link-source="' + sourceKey + '"]')
  const [receipt] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === ROUTES.dispatch && r.request().postDataJSON().verb === 'addEdge'),
    deepPort.press('Enter'),
  ])
  assert(receipt.ok())
  assert.deepEqual(writes.slice(before).map(({ verb, payload }) => [verb, payload]), [
    ['addEdge', { a:{ cardId:sourceId, nodeId:sourceId }, b:{ cardId:farId, nodeId:'deep-8' }, directed:true }],
  ])
  assert(board.snapshot().edges.some(edge => !edge.deleted && edge.a.cardId === sourceId && edge.b.nodeId === 'deep-8'))
}
