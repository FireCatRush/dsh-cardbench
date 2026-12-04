import assert from 'node:assert/strict'
import { ROUTES } from '../src/shared/protocol.js'

const button = (scope, name) => scope.getByRole('button', {name, exact:true})
const endpoint = (scope, attr, key) => scope.locator('[' + attr + '="' + key + '"]')
const names = ['网格', '并排', '画布']

async function setTools(page, open) {
  const toggle = page.locator('[data-canvas-tools-toggle]')
  if ((await page.locator('.cb-canvas-tools').isVisible()) !== open) await toggle.click()
}

async function setExpanded(button, open) {
  if ((await button.getAttribute('aria-expanded') === 'true') !== open) await button.click()
}

async function drawn(path) {
  await path.waitFor({state:'attached'})
  // A horizontal SVG path has zero bounding-box height but still paints its stroke.
  assert(await path.evaluate(el => el.getTotalLength() > 0 && getComputedStyle(el).stroke !== 'none'))
}

async function writeFrom(page, verb, action) {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === ROUTES.dispatch && r.request().postDataJSON().verb === verb),
    action(),
  ])
  const receipt = await response.json()
  assert.equal(response.status(), 200, JSON.stringify(receipt))
  return receipt
}

function center(box) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

// Sample the painted SVG in screen coordinates while the user is still choosing
// the other end. A successful POST on pointerup alone misses a broken preview.
async function checkPreview(page, port, writes) {
  const source = center(await port.boundingBox())
  const path = page.locator('[data-canvas-preview]')
  const before = writes.length
  await page.mouse.move(source.x, source.y)
  await page.mouse.down()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await port.getAttribute('aria-pressed'), 'false', 'A synthesized click cannot restart a canceled gesture')
  for (const gesture of ['drag', 'click']) {
    await page.mouse.move(source.x, source.y)
    if (gesture === 'drag') await page.mouse.down()
    else await page.mouse.click(source.x, source.y)
    for (const delta of [35, 80]) {
      const cursor = { x: source.x + delta, y: source.y + delta / 2 }
      await page.mouse.move(cursor.x, cursor.y)
      await page.waitForFunction(({ source, cursor }) => {
        const path = document.querySelector('[data-canvas-preview]')
        if (!path?.getAttribute('d') || !path.checkVisibility() || getComputedStyle(path).stroke === 'none') return false
        const matrix = path.getScreenCTM()
        const close = (length, point) => {
          const p = path.getPointAtLength(length).matrixTransform(matrix)
          return Math.hypot(p.x - point.x, p.y - point.y) < 3
        }
        return close(0, source) && close(path.getTotalLength(), cursor)
      }, { source, cursor }, { timeout: 2000 })
    }
    await page.keyboard.press('Escape')
    if (gesture === 'drag') await page.mouse.up()
    assert(!(await path.getAttribute('d')) || !await path.isVisible(), 'Cancel clears the visible draft')
    assert.equal(await port.getAttribute('aria-pressed'), 'false')
    assert.equal(writes.length, before, 'Preview and cancellation never commit an edge')
  }
}

export async function checkCanvasInteractions(page, board, edge, writes) {
  page.setDefaultTimeout(5000)
  const layouts = page.getByRole('group', {name:'白板布局'})
  const frame = key => endpoint(page, 'data-canvas-node', key)
  const act = (operation, key) => endpoint(page, 'data-canvas-' + operation, key)
  const port = key => endpoint(page, 'data-port', key)
  const wire = (a, b) => page.locator('[data-canvas-wire][data-from="' + a + '"][data-to="' + b + '"], ' +
    '[data-canvas-wire][data-from="' + b + '"][data-to="' + a + '"]')
  const activeEdges = () => board.snapshot().edges.filter(row => !row.deleted)
  const tile = page.locator('[data-cb-card="c0"]')
  await tile.waitFor()
  assert.deepEqual(await layouts.getByRole('button').allTextContents(), names)
  assert.equal(await tile.locator('[data-child-outline]').count(), 1)
  assert.equal(await tile.getByText('现场观测', { exact: true }).count(), 0)
  await button(layouts,'画布').click()
  assert.equal(await page.locator('.cb-canvas-tools').isVisible(), false)
  assert.equal(await frame('c0/field').count(), 0)
  await checkPreview(page, port('c0/c0'), writes)
  const source = center(await port('c0/c0').boundingBox())
  const body = center(await frame('c1/c1').boundingBox())
  await page.mouse.move(source.x,source.y)
  await page.mouse.down()
  await page.mouse.move(body.x,body.y,{steps:5})
  await page.mouse.up()
  assert.equal(await port('c0/c0').getAttribute('aria-pressed'),'false')
  assert.deepEqual(writes, [], 'Dropping on a card body must not create a connection to its root')
  await page.getByRole('status').filter({hasText:'未连接。请松手到节点右侧圆点'}).waitFor()
  await button(layouts,'网格').click()
  await tile.locator('[data-child-outline]').click()
  await page.locator('[data-node-id="field"]').click()
  await page.locator('[data-node-id="field"][aria-selected=true]').waitFor()
  await button(page,'在画布中定位').click()
  await act('select','c0/field').and(page.locator('[aria-pressed=true]')).waitFor()
  assert.equal(await button(layouts,'画布').getAttribute('aria-pressed'), 'true')
  await setExpanded(act('fold','c0/field'), true)
  await setExpanded(act('fold','c1/c1'), true)
  const subtree = frame('c0/field')
  await subtree.locator('[data-canvas-node="c0/temp"]').waitFor()
  assert.equal(await frame('c0/hour').count(), 0)
  const fourth = page.locator('[data-canvas-id="c3"]')
  const firstSlot = page.locator('[data-canvas-id="c0"]')
  async function assertReadable() {
    const first = await firstSlot.boundingBox(), next = await fourth.boundingBox()
    assert(next.y >= first.y + first.height, 'Unplaced cards in the same column must leave their titles readable')
  }
  await assertReadable()
  const cross = wire('c0/temp','c1/report')
  await drawn(cross)
  const all = page.locator('[data-canvas-all-links]')
  await setTools(page, true)
  assert.equal(await all.getAttribute('aria-pressed'), 'false')
  await all.click()
  assert.equal(await cross.count(), 0, 'Selected-only mode excludes unrelated edges')
  await setTools(page, true)
  await all.click()
  await setTools(page, false)
  await drawn(cross)
  await act('fold','c0/field').click()
  await assertReadable()
  assert.equal(await frame('c0/temp').count(), 0)
  await drawn(wire('c0/field','c1/report'))
  await act('proxy','c0/field').click()
  await act('locate','c0/temp').click()
  await drawn(cross)
  await act('select','c0/field').click()
  await setTools(page, true)
  await act('focus','c0/field').click()
  await act('select','c0/temp').click()
  await act('open','c0/temp').click()
  await page.locator('[data-node-id="temp"][aria-selected=true]').waitFor()
  await button(page.getByRole('dialog'),'返回画布').click()
  await page.locator('[data-canvas-home]').click()
  const world = page.locator('.cb-canvas-world')
  const camera = await world.evaluate(el => el.style.transform)
  await act('select','c0/temp').click()
  await act('open','c0/temp').click()
  await button(page.getByRole('dialog'),'返回画布').click()
  assert.equal(await world.evaluate(el => el.style.transform), camera)
  await drawn(cross)
  await setTools(page, true)
  assert.equal(await all.getAttribute('aria-pressed'),'false')
  await setTools(page, false)
  assert(await act('select','c0/temp').getAttribute('aria-pressed') === 'true', 'Return restores the original canvas endpoint')
  assert.deepEqual(writes, [], 'Grid, outline, focus, folds, and canvas navigation are read-only')

  // The whole-board list keeps both real paths when the card at the far end
  // is excluded by both group and query. Locate temporarily reveals that card.
  const search = page.getByRole('searchbox')
  const filter = page.getByRole('button', {name:/^筛选分组/})
  async function chooseGroup(name) {
    await filter.click()
    await page.getByRole('option', {name:new RegExp('^' + name)}).click()
  }
  await chooseGroup('想法')
  await search.fill('样本记录')
  await frame('c1/report').waitFor({state:'detached'})
  const list = page.locator('[data-canvas-links]')
  await setTools(page, true)
  await list.click()
  const row = endpoint(page, 'data-edge', edge.id)
  const destination = endpoint(row, 'data-canvas-locate','c1/report')
  assert.match(await destination.textContent(), /秋季观测计划.*整理周报/)
  await destination.click()
  await frame('c1/report').waitFor()
  assert.equal(await search.inputValue(), '样本记录')
  assert.match(await filter.getAttribute('aria-label'), /想法/)
  assert.equal(await frame('c2/c2').count(), 0)
  await button(page,'返回筛选结果').click()
  await frame('c1/report').waitFor({state:'detached'})
  await search.fill('不存在的标题')
  assert.equal(await frame('c0/c0').count(), 0)
  await setTools(page, true)
  await list.click()
  await destination.click()
  await frame('c1/report').waitFor()
  assert.equal(await search.inputValue(), '不存在的标题')
  await search.fill('样本')
  await frame('c1/report').waitFor({state:'detached'})
  await search.fill('')
  await chooseGroup('全部分组')
  await frame('c1/report').waitFor()
  assert.deepEqual(writes, [])

  // The production Host verifies endpoint identities, direction conflicts,
  // tombstone revisions on undo, and optimistic position revisions.
  await setTools(page, true)
  if (await all.getAttribute('aria-pressed') !== 'false') await all.click()
  const mode = page.locator('select[data-canvas-mode]')
  await mode.selectOption('directed')
  await setTools(page, false)
  await port('c0/review').press('Enter')
  await port('c0/field').press('Enter')
  const within = wire('c0/review','c0/field')
  await drawn(within)
  let forward = activeEdges().find(row => row.a.nodeId === 'review' && row.b.nodeId === 'field')
  assert(forward?.directed)
  // A peer removes the edge after this window's last snapshot. Only the Host
  // can confirm whether a repeat gesture is a duplicate or has a stale base.
  const snapshot = board.snapshot()
  let submitted = false
  function unfreeze(request) {
    if (request.url().endsWith(ROUTES.dispatch) && request.postDataJSON()?.verb === 'addEdge') submitted = true
  }
  page.on('request', unfreeze)
  const freeze = route => submitted ? route.continue() : route.fulfill({json:snapshot})
  await page.route('**/api/cardbench/cards', freeze)
  try {
    const { edge: tombstone } = await board.removeEdge({ ...forward, ifRev:forward.rev })
    await port('c0/review').click()
    const [conflict] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith(ROUTES.dispatch) && r.request().postDataJSON().verb === 'addEdge', {timeout:3000}),
      port('c0/field').click(),
    ])
    assert.equal(conflict.status(),409)
    assert.deepEqual((await conflict.json()).edge,tombstone)
    await within.waitFor({state:'detached'})
    await port('c0/review').click()
    const retried = await writeFrom(page,'addEdge',() => port('c0/field').click())
    assert(retried.changed && retried.edge.rev > tombstone.rev)
    forward = retried.edge
  } finally {
    page.off('request', unfreeze)
    await page.unroute('**/api/cardbench/cards', freeze)
  }
  await drawn(within)
  await port('c0/review').click()
  const duplicate = await writeFrom(page,'addEdge',() => port('c0/field').click())
  assert(!duplicate.changed && duplicate.edge.rev === forward.rev)
  await port('c0/field').click()
  const {edge:reverse} = await writeFrom(page,'addEdge',() => port('c0/review').click())
  const shared = within.and(page.locator('[marker-start][marker-end]'))
  await drawn(shared)
  assert.equal(await within.count(), 1)
  await setTools(page, true)
  await list.click()
  const {edge:removed} = await writeFrom(page,'removeEdge',() => act('remove',reverse.id).click())
  assert(removed.deleted && removed.rev > reverse.rev)
  assert(activeEdges().some(row => row.id === forward.id))
  const undo = page.locator('[data-canvas-undo]')
  const restored = await writeFrom(page,'addEdge',() => undo.click())
  assert.equal(restored.edge.id, reverse.id)
  assert.equal(writes.at(-1).ifRev, removed.rev)
  assert(activeEdges().some(row => row.id === reverse.id && row.rev > removed.rev))
  await drawn(shared)
  if (await act('remove',reverse.id).isVisible()) await page.keyboard.press('Escape')

  await setTools(page, true)
  await mode.selectOption('undirected')
  await setTools(page, false)
  await port('c0/field').press('Enter')
  await port('c0/review').press('Enter')
  await page.getByText(/这两个端点已有有向关联/).waitFor()
  assert.deepEqual(activeEdges().filter(row => row.a.cardId === 'c0' && row.b.cardId === 'c0').map(row => row.id).sort(),
    [forward.id,reverse.id].sort(), 'A conflicting type cannot replace one direction')
  await port('c0/review').press('Enter')
  assert.equal(await port('c0/review').getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  assert.equal(await port('c0/review').getAttribute('aria-pressed'), 'false')
  await port('c0/review').press('Enter')
  const writeCount = writes.length
  const grip = page.locator('[data-canvas-id="c0"] .cb-drag-handle')
  const start = await grip.boundingBox()
  await page.mouse.move(start.x+start.width/2,start.y+start.height/2)
  await page.mouse.down()
  await page.mouse.move(start.x+start.width/2+45,start.y+start.height/2+30,{steps:8})
  const moved = await writeFrom(page,'moveCard',() => page.mouse.up())
  assert.equal(moved.position.id,'c0')
  assert.deepEqual(writes.slice(writeCount).map(item => item.verb), ['moveCard'])
  const shifted = await writeFrom(page,'moveCard',() => grip.press('ArrowRight'))
  assert(shifted.position.x > moved.position.x && shifted.position.y === moved.position.y)
  assert.equal(await port('c0/review').getAttribute('aria-pressed'), 'true', 'Moving the card preserves the pending connection')
  const joined = await writeFrom(page,'addEdge',() => port('c1/report').press('Enter'))
  const plain = wire('c0/review','c1/report')
  await drawn(plain)
  assert.equal(joined.edge.directed,false)
  assert.equal(await plain.getAttribute('marker-start'), null)
  assert.equal(await plain.getAttribute('marker-end'), null)
  await setTools(page, true)
  await button(page,'适应画布').click()
  const from = await port('c0/third').boundingBox(), to = await port('c1/report').boundingBox()
  await page.mouse.move(from.x+from.width/2,from.y+from.height/2)
  await page.mouse.down()
  await page.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:10})
  const dragged = await writeFrom(page,'addEdge',() => page.mouse.up())
  assert.deepEqual(new Set([dragged.edge.a.nodeId,dragged.edge.b.nodeId]), new Set(['third','report']))
  assert.deepEqual(writes.slice(writeCount).map(item => item.verb), ['moveCard','moveCard','addEdge','addEdge'])
  assert.equal(board.snapshot().positions.length, 1, 'Dragging a port must never move either endpoint card')
  await act('fold','c0/c0').click()
  assert.deepEqual(await firstSlot.evaluate(el => [el.offsetLeft, el.offsetTop]), [shifted.position.x, shifted.position.y])

  for (const previous of [{view:'network',boardStatus:'archived'}, {section:'tree',boardStatus:'archived'}]) {
    await page.evaluate(nav => {
      localStorage.setItem('dsh-cardbench.view.v1','split')
      sessionStorage.setItem('dsh-cardbench.navigation.v1',JSON.stringify(nav))
    }, previous)
    await page.reload()
    await port('c0/c0').waitFor()
    assert.equal(await act('fold','c0/c0').getAttribute('aria-expanded'), 'false')
    assert.equal(await button(layouts,'画布').getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await layouts.getByRole('button').allTextContents(), names)
  }
  // A real zoomed canvas where the native button is only 9px wide.
  const sibling = board.snapshot().threads.find(row => row.id === 'review')
  await board.renameThread(sibling.id,sibling.rev,'现场观测')
  await page.evaluate(() => sessionStorage.setItem('dsh-cardbench.canvas.camera.v1.active',
    JSON.stringify({x:70, y:24, scale:0.4096})))
  await page.reload()
  await setExpanded(act('fold','c0/c0'), true)
  const fromPort = port('c1/c1')
  const beforeHits = writes.length
  async function ambiguousDrop() {
    const start = center(await fromPort.boundingBox())
    await page.mouse.move(start.x,start.y)
    await page.mouse.down()
    const a = center(await port('c0/field').boundingBox()), b = center(await port('c0/review').boundingBox())
    await page.mouse.move((a.x+b.x)/2, (a.y+b.y)/2, {steps:6})
    await page.mouse.up()
    const dialog = page.getByRole('dialog', {name:'选择要连接的节点'})
    await dialog.waitFor()
    assert.deepEqual(await dialog.locator('[data-port-choice]').evaluateAll(els => els.map(el => el.dataset.portChoice).sort()),
      ['c0/field','c0/review'])
    assert.equal(await dialog.locator('[data-port-choice="c0/field"]').innerText(), '样本记录 › [#ield] 现场观测')
    assert.equal(await dialog.locator('[data-port-choice="c0/review"]').innerText(), '样本记录 › [#view] 现场观测')
    return dialog
  }
  await ambiguousDrop()
  await page.keyboard.press('Escape')
  const dialog = await ambiguousDrop()
  assert.equal(writes.length, beforeHits)
  const chosen = await writeFrom(page,'addEdge',() => dialog.locator('[data-port-choice="c0/review"]').click())
  assert.deepEqual(new Set([chosen.edge.a.nodeId, chosen.edge.b.nodeId]), new Set(['c1','review']))
  await fromPort.click()
  const targetBox = await port('c2/c2').boundingBox(), target = center(targetBox)
  assert(targetBox.width < 16)
  await page.mouse.move(target.x+8,target.y)
  await port('c2/c2').and(page.locator('[data-link-target]')).waitFor()
  const offset = await writeFrom(page,'addEdge',() => page.mouse.click(target.x+8,target.y))
  assert.deepEqual(new Set([offset.edge.a.nodeId, offset.edge.b.nodeId]), new Set(['c1','c2']))
  assert.equal(writes.length, beforeHits + 2)
  await board.renameThread(sibling.id,board.snapshot().threads.find(row => row.id === sibling.id).rev,sibling.title)
  await checkConcurrentGesture(page, board, writes)
}

async function checkConcurrentGesture(page, board, writes) {
  const a = await board.createCard({ title:'手势起点' }, 'human')
  const b = await board.createCard({ title:'手势终点' }, 'human')
  await board.moveCard({ id:a.id, x:-2500, y:20, ifRev:0 })
  await board.moveCard({ id:b.id, x:-2170, y:20, ifRev:0 })
  // Cross the small-board/culling threshold while the pointer is captured.
  for (let i = board.snapshot().cards.filter(c => c.status === 'active').length; i < 20; i++) {
    await board.createCard({ title:'手势样本 ' + i }, 'human')
  }
  const port = id => endpoint(page, 'data-port', id + '/' + id)
  const grip = page.locator('[data-canvas-id="' + b.id + '"] .cb-drag-handle')
  async function camera(x, scale) {
    await page.evaluate(view => sessionStorage.setItem('dsh-cardbench.canvas.camera.v1.active', JSON.stringify(view)), { x, y:40, scale })
    await page.reload()
    await port(a.id).waitFor()
  }
  await camera(400, .125)
  await port(a.id).press('Enter')
  const before = writes.length
  assert(await grip.evaluate(el => {
    const box = el.getBoundingClientRect(), p = el.closest('[data-canvas-id]').querySelector('[data-port]').getBoundingClientRect()
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    return el.contains(document.elementFromPoint(x, y)) && Math.abs(x - p.x - p.width / 2) < 12 && Math.abs(y - p.y - p.height / 2) < 12
  }))
  await grip.click()
  await page.locator('.cb-free-canvas[data-placing]').waitFor()
  assert.equal(await port(a.id).getAttribute('aria-pressed'), 'true')
  assert.equal(writes.length, before, 'An adjacent move handle cannot commit the pending connection')
  const destination = page.locator('[data-canvas-id="' + a.id + '"]')
  const moved = await writeFrom(page, 'moveCard', () => destination.click({ position:{ x:4, y:13 } }))
  assert.equal(moved.position.id, b.id)
  assert.equal(await port(a.id).getAttribute('aria-pressed'), 'true')
  await board.moveCard({ id:b.id, x:-2170, y:20, ifRev:moved.position.rev })

  await camera(2620, 1)
  const preview = page.locator('[data-canvas-preview][d]')
  async function dragToTarget() {
    const from = center(await port(a.id).boundingBox()), to = center(await port(b.id).boundingBox())
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps:4 })
    await preview.waitFor({ state:'attached' })
  }
  await dragToTarget()
  const peer = await board.createCard({ title:'另一窗口新建' }, 'human')
  // Place the new card on screen to observe the peer update through the UI.
  await board.moveCard({ id:peer.id, x:-2500, y:250, ifRev:0 })
  await port(peer.id).waitFor({ timeout:18000 })
  assert.equal(await port(a.id).getAttribute('aria-pressed'), 'true')
  assert.equal(await preview.count(), 1)
  const receipt = await writeFrom(page, 'addEdge', () => page.mouse.up())
  assert.deepEqual([receipt.edge.a.nodeId, receipt.edge.b.nodeId, receipt.edge.directed], [a.id, b.id, true])

  await dragToTarget()
  const archived = await board.changeCardStatus(a.id, board.getCard(a.id).card.rev, 'archive')
  assert(archived.ok)
  await port(a.id).waitFor({ state:'detached', timeout:18000 })
  await preview.waitFor({ state:'detached' })
  await page.mouse.up()
  assert.deepEqual(writes.slice(before).map(w => w.verb), ['moveCard', 'addEdge'])
}

export async function checkCanvasTouch(page, writes) {
  const first = endpoint(page,'data-port','c0/c0')
  const second = endpoint(page,'data-port','c0/field')
  await page.getByRole('searchbox').fill('样本记录')
  await setExpanded(endpoint(page,'data-canvas-fold','c0/c0'), true)
  await setTools(page, true)
  await button(page,'适应画布').tap()
  await setTools(page, true)
  await page.locator('select[data-canvas-mode]').selectOption('directed')
  await setTools(page, false)
  const before = writes.length
  await first.tap()
  assert.equal(await first.getAttribute('aria-pressed'), 'true', 'Tapping the visible root port must select it as the source')
  const hit = await second.evaluate(el => {
    const box = el.getBoundingClientRect()
    return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('[data-port]')?.dataset.port
  })
  assert.equal(hit,'c0/field','The pending connection prompt and tools must leave the fitted destination port reachable')
  const receipt = await writeFrom(page,'addEdge',() => second.tap())
  assert.deepEqual([receipt.edge.a.nodeId, receipt.edge.b.nodeId, receipt.edge.directed], ['c0','field',true])
  assert.deepEqual(writes.slice(before).map(item => item.verb), ['addEdge'])
  await second.tap()
  const root = await first.boundingBox(), middle = center(root)
  const returned = await writeFrom(page,'addEdge',() => page.touchscreen.tap(middle.x - 20, middle.y))
  assert.deepEqual([returned.edge.a.nodeId, returned.edge.b.nodeId], ['field','c0'])
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}
