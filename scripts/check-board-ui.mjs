// Optional browser acceptance of the shipped bundle. See docs/acceptance-0.0.4.md.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROUTES } from '../src/shared/protocol.js'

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
  const bundle = {name:'dsh-cardbench', version:'0.0.4', installed:true, enabled:true, availability:'profile', source:'file:/fixture/board.tgz'}
  window.versionFixture = { bundle, installs: [] }
  const pluginManager = {
    listBundles: async () => ({ok:true, value:[bundle]}),
    installBundle: async (spec, {expected}) => {
      window.versionFixture.installs.push(expected.version)
      bundle.version = expected.version
      bundle.source = 'file:' + spec
      return {ok:true, value:{bundle:bundle.name, version:bundle.version, application:'restart-required'}}
    }
  }
  factory(() => React).apply({
    effect: fn => fn(), inject: (keys, fn) => {
      if (keys.includes('remote.pluginManager')) fn({remote:{pluginManager}, effect:effect => effect()})
    },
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
  const errors = [], writes = [], prepared = []
  let catalogReads = 0, offline = false
  let preparationGate
  page.on('pageerror', error => errors.push(error.message))
  function respond(route) {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: shell })
    if (assets.has(path)) return route.fulfill({ contentType: 'text/javascript', body: assets.get(path) })
    if (request.method() === 'POST') writes.push(path)
    if (path === ROUTES.releaseVersions) {
      catalogReads++
      const releases = ['0.0.5', '0.0.4', '0.0.3', '0.0.2', '0.0.1'].map(version => ({version, installable:version !== '0.0.2'}))
      return offline ? route.fulfill({ status:503, json:{error:'release_catalog_unavailable'} })
        : route.fulfill({json:{latestVersion:releases[0].version, releases}})
    }
    if (path === ROUTES.releasePackage) {
      const {version} = request.postDataJSON()
      prepared.push(version)
      const spec = '/fixture/DSH profile with spaces/verified releases/dsh-cardbench-' + version + '.tgz'
      return Promise.resolve(preparationGate).then(() => route.fulfill({json:{version, spec}}))
    }
    if (path.endsWith('/cards')) return route.fulfill({ json: { cards, threads, edges: [edge], positions: [], edgeTypes: ['directed','undirected'] } })
    return route.fulfill({ status: 404, body: '' })
  }
  await page.route('http://board.test/**', respond)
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
  assert.equal(catalogReads, 0, 'Browsing the board must not contact the release catalog')
  const mobile = await browser.newPage({ viewport:{width:320,height:540}, hasTouch:true })
  mobile.on('pageerror', error => errors.push(error.message))
  await mobile.route('http://board.test/**', respond)
  await mobile.goto('http://board.test/')
  const button = (scope, name) => scope.getByRole('button', {name, exact:true})
  const versions = button(mobile,'版本管理')
  const dialog = mobile.getByRole('dialog', {name:'版本管理'})
  const select = dialog.getByRole('combobox', {name:'选择版本'})
  offline = true
  for (const layout of ['网格','并排','自由画布','关系图']) {
    const before = catalogReads
    await button(mobile,layout).tap()
    assert.equal(catalogReads, before)
    const bounds = await versions.boundingBox()
    assert(bounds.width >= 44 && bounds.height >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= 320)
    await versions.tap()
    if (offline) {
      await dialog.getByRole('alert').waitFor()
      assert.equal(await dialog.locator('dd').first().textContent(),'0.0.4')
      offline = false
      await button(dialog,'刷新版本').tap()
    }
    await select.waitFor()
    await mobile.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    assert(await versions.evaluate(el => el === document.activeElement))
  }
  await versions.tap()
  await select.selectOption('0.0.2')
  assert(await button(dialog,'切换到 0.0.2').isDisabled())
  await select.selectOption('0.0.1')
  const confirm = dialog.getByRole('checkbox')
  await confirm.check()
  await select.selectOption('0.0.3')
  assert(!await confirm.isChecked())
  assert(await button(dialog,'切换到 0.0.3').isDisabled())
  assert.deepEqual(prepared, [], 'Selecting or confirming a release alone must not start installation')
  await confirm.check()
  await button(dialog,'切换到 0.0.3').tap()
  await dialog.getByText('请重启当前 DSH 实例，再打开白板以启用此版本。').waitFor()
  assert.equal(await dialog.locator('dd').first().textContent(),'0.0.3')
  assert.deepEqual(prepared,['0.0.3'])
  await mobile.evaluate(() => { window.versionFixture.bundle.source = 'link:/fixture/source' })
  await button(dialog,'刷新版本').tap()
  await button(dialog,'准备正式包 0.0.3').waitFor()
  await select.selectOption('0.0.1')
  await dialog.getByText(/0.0.1 使用第 1 版存储格式/).waitFor()
  assert.equal(await confirm.count(), 0, 'Preparing an older release does not downgrade a development profile')
  let finishPreparation
  preparationGate = new Promise(resolve => { finishPreparation = resolve })
  await button(dialog,'准备正式包 0.0.1').tap()
  await dialog.getByText('正在准备并校验 0.0.1 的安装包…').waitFor()
  finishPreparation()
  preparationGate = null
  const pathField = dialog.getByRole('textbox', {name:'DSH 主机上的安装包路径'})
  const spec = '/fixture/DSH profile with spaces/verified releases/dsh-cardbench-0.0.1.tgz'
  await pathField.waitFor()
  assert.equal(await pathField.inputValue(), spec)
  assert(await pathField.evaluate(el => el.readOnly && document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length))
  const fieldBounds = await pathField.boundingBox()
  assert(fieldBounds.height >= 44 && fieldBounds.x >= 0 && fieldBounds.x + fieldBounds.width <= 320)
  assert.equal(await dialog.locator('dd').first().textContent(), '0.0.3')
  await dialog.getByText('0.0.1 的安装包已校验，等待手动安装。').waitFor()
  assert.equal(await dialog.getByText('已安装 0.0.1。').count(), 0)
  assert.equal(await dialog.locator('.cb-version-activation').count(), 0)
  await select.selectOption('0.0.5')
  assert.equal(await pathField.count(), 0, 'Changing the selected release removes the old path')
  await button(dialog,'准备正式包 0.0.5').tap()
  await pathField.waitFor()
  await button(dialog,'刷新版本').tap()
  await button(dialog,'准备正式包 0.0.5').waitFor()
  assert.equal(await pathField.count(), 0, 'Refreshing the catalog clears the previous package handoff')
  // Another window changed the origin of the same installed version since the latest read.
  await mobile.evaluate(() => { window.versionFixture.bundle.source = 'file:/fixture/updated.tgz' })
  await button(dialog,'准备正式包 0.0.5').tap()
  await dialog.getByRole('alert').waitFor()
  assert.deepEqual(prepared, ['0.0.3','0.0.1','0.0.5'])
  assert.deepEqual(await mobile.evaluate(() => window.versionFixture.installs), ['0.0.3'], 'Preparing a development package must never call native installation')
  assert.deepEqual(errors, [])
  console.log('OK: direct grid entry, nested containers, fixed neighbor, proxy, branch return and leaf-to-outline in Chrome ' + browser.version())
  console.log('OK: all four version entries on a 320px touch panel, on-demand reads, offline retry, missing asset, confirmed downgrade and activation receipt')
  console.log('OK: verified host path for development links, copy-ready field, no native install and stale source protection')
} finally {
  await browser.close()
}
