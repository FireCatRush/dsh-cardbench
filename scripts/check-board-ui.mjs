// Optional browser acceptance of the shipped bundle. See docs/acceptance-0.0.4.md.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const deps = process.argv[2] || join(root, 'dist/ui-qa')
const requireQA = createRequire(join(resolve(deps), 'package.json'))
const { chromium } = requireQA('playwright-core')
const assets = new Map([['/client', await readFile(join(root, 'src/client/client.js'))]])
for (const name of ['react', 'react-dom']) {
  const library = dirname(requireQA.resolve(name + '/package.json'))
  assets.set('/' + name, await readFile(join(library, 'umd', name + '.production.min.js')))
}
const shell = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>body{margin:0}main{height:100dvh}</style><main></main>
<script src="/react"></script><script src="/react-dom"></script><script>
window.__ModuleLoader__ = {load({factory}) {
  let labels
  factory(() => React).apply({
    effect: fn => fn(), inject: () => {},
    locale: {register: (_, messages) => {labels = messages}, bind: () => key => labels.zh[key]},
    slots: {inject: (_, fn) => fn(), register: (slot, view) => {
      if (slot.name === 'main') ReactDOM.createRoot(document.querySelector('main')).render(React.createElement(view))
    }}
  })
}}
</script><script src="/client"></script>`
const cards = ['样本记录', '秋季观测计划', '随笔', '第四张卡'].map((title, i) => ({
  id: 'c' + i, title, body: '一次现场记录。', kind: 'idea', status: 'active', rev: 1, order: i,
  createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z',
}))
const thread = (id, title, cardId, parentThreadId) => ({ id, title, cardId, parentThreadId, kind: 'idea', rev: 1 })
const threads = [
  thread('field', '现场观测', 'c0', 'c0'), thread('review', '复核', 'c0', 'c0'), thread('third', '照片', 'c0', 'c0'),
  thread('temp', '气温变化', 'c0', 'field'), thread('hour', '每小时读数', 'c0', 'temp'),
  thread('report', '整理周报', 'c1', 'c1'),
]
const edge = { id: 'line', a: { cardId: 'c0', nodeId: 'temp' }, b: { cardId: 'c1', nodeId: 'report' }, directed: true, rev: 1 }
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 } })
  const errors = [], writes = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('http://board.test/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: shell })
    if (assets.has(path)) return route.fulfill({ contentType: 'text/javascript', body: assets.get(path) })
    if (request.method() === 'POST') writes.push(path)
    if (path.endsWith('/cards')) return route.fulfill({ json: { cards, threads, edges: [edge], positions: [], edgeTypes: ['directed','undirected'] } })
    return route.fulfill({ status: 404, body: '' })
  })
  await page.goto('http://board.test/')
  const tile = page.locator('[data-cb-card="c0"]')
  await tile.waitFor()
  assert.equal(await tile.locator('[data-child-node]').count(), 2)
  await tile.locator('[data-child-node="field"]').click()
  await page.locator('[data-node-id="field"][aria-selected=true]').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '自由画布', exact: true }).click()

  const frame = key => page.locator('[data-canvas-node="' + key + '"]')
  const act = (name, key) => page.locator('[data-canvas-' + name + '="' + key + '"]')
  const parent = frame('c0/field')
  await parent.locator('[data-canvas-node="c0/temp"]').waitFor()
  assert.equal(await frame('c0/hour').count(), 0)
  const fourth = page.locator('[data-canvas-id="c3"]')
  const position = () => fourth.evaluate(el => [el.offsetLeft, el.offsetTop])
  const before = await position()
  await act('fold', 'c0/field').click()
  assert.deepEqual(await position(), before, 'An unplaced neighbor must keep its coordinates when a branch folds')
  assert.equal(await frame('c0/temp').count(), 0)
  await act('proxy', 'c0/field').click()
  await act('locate', 'c0/temp').click()
  await frame('c0/temp').waitFor()
  assert(await page.locator('[data-canvas-wire][data-from="c0/temp"], [data-canvas-wire][data-to="c0/temp"]').count())
  await act('focus', 'c0/field').click()
  await page.getByRole('button', { name: '返回自由画布', exact: true }).click()
  await act('open', 'c0/temp').click()
  await page.locator('[data-node-id="temp"][aria-selected=true]').waitFor()
  await page.getByRole('button', { name: '查看关系图', exact: true }).click()
  const selectedInGraph = page.locator('[data-selected=true] [data-select="c0/temp"]')
  await selectedInGraph.waitFor()
  await page.getByRole('button', { name: '打开节点', exact: true }).click()
  await page.locator('[data-node-id="field"]').click()
  await page.getByRole('button', { name: '返回关系图', exact: true }).click()
  await selectedInGraph.waitFor()
  assert.deepEqual(writes, [], 'Projection and navigation must be read-only')
  assert.deepEqual(errors, [])
  console.log('OK: direct grid entry, nested containers, fixed neighbor, proxy, branch return and leaf-to-outline in Chrome ' + browser.version())
} finally {
  await browser.close()
}
