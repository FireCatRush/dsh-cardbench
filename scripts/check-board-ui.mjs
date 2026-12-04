// Optional browser acceptance of the shipped bundle. See docs/acceptance-0.0.4.md.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROUTES } from '../src/shared/protocol.js'
import { createBoard } from '../src/host/board.js'
import { registerRoutes } from '../src/host/routes.js'
import { checkCanvasInteractions, checkCanvasTouch } from './check-canvas-interactions.mjs'

import { checkCanvasViewport } from './check-canvas-viewport.mjs'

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
<style>:root{--dsw-alias-brand-primary:#265f80;--dsw-alias-label-primary:#1a2833;--dsw-alias-label-secondary:#42596a;
--dsw-alias-border-l1:#d6dfe6;--dsw-alias-border-l2:#b9c9d4;--dsw-alias-bg-base:#f7f9fb;--dsw-alias-bg-layer-1:white;
--dsw-alias-bg-layer-2:#e9eff2}body{margin:0}main{height:100dvh}</style><main></main>
<script src="/react"></script><script src="/react-dom"></script><script>
window.__ModuleLoader__ = {load({factory}) {
  let labels
  const bundle = {name:'dsh-cardbench', version:'0.0.4', installed:true, enabled:true, availability:'profile', source:'file:/fixture/board.tgz'}
  window.versionFixture = { bundle, installs: [] }
  const pluginManager = {listBundles: async () => ({ok:true, value:[{...bundle}]})}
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
  id: 'c' + i, title, body: '一次现场记录。', kind: i === 1 ? 'reference' : 'idea', status: 'active', rev: 1, order: i,
  createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z',
}))
const thread = (id, title, cardId, parentThreadId) => ({ id, title, cardId, parentThreadId, kind: 'idea', rev: 1 })
const threads = [
  thread('field', '现场观测', 'c0', 'c0'), thread('review', '复核', 'c0', 'c0'), thread('third', '照片', 'c0', 'c0'),
  thread('temp', '气温变化', 'c0', 'field'), thread('hour', '每小时读数', 'c0', 'temp'),
  thread('report', '整理周报', 'c1', 'c1'),
]
const tables = new Map()
const storage = { table(name) {
  if (!tables.has(name)) tables.set(name, new Map())
  const records = tables.get(name)
  return {
    get: id => records.get(id), entries: () => records.entries(), put: (id, row) => records.set(id, row),
    update(id, transform) {
      const row = transform(records.get(id))
      records.set(id, row)
      return row
    },
  }
} }
for (const row of cards) storage.table('cards').put(row.id, row)
for (const row of threads) storage.table('threads').put(row.id, row)
const board = createBoard({}, storage)
const { edge } = await board.addEdge({ a: { cardId: 'c0', nodeId: 'temp' }, b: { cardId: 'c1', nodeId: 'report' }, directed: true })
const routes = new Map()
registerRoutes({ effect: run => run(), connection: { fetch: { register: route => routes.set(route.path, route.fetch) } } }, run => run(board))
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 } })
  const errors = [], writes = [], prepared = []
  let catalogReads = 0, offline = false
  let preparationGate
  function onPageError(error) { errors.push(error.message); console.error(error) }
  page.on('pageerror', onPageError)
  async function respond(route) {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: shell })
    if (assets.has(path)) return route.fulfill({ contentType: 'text/javascript', body: assets.get(path) })
    if (path === ROUTES.dispatch) writes.push(request.postDataJSON())
    if (path === ROUTES.releaseVersions) {
      catalogReads++
      const releases = ['0.0.5', '0.0.4', '0.0.3', '0.0.2', '0.0.1'].map(version => ({version, installable:version !== '0.0.2'}))
      return offline ? route.fulfill({ status:503, json:{error:'release_catalog_unavailable'} })
        : route.fulfill({json:{latestVersion:releases[0].version, releases}})
    }
    if (path === ROUTES.releasePackage || path === ROUTES.releaseInstall) {
      const {version} = request.postDataJSON()
      prepared.push(version)
      const spec = '/fixture/DSH profile with spaces/verified releases/dsh-cardbench-' + version + '.tgz'
      await preparationGate
      if (path === ROUTES.releasePackage) return route.fulfill({json:{version, spec}})
      const command = request.postDataJSON()
      const receipt = await request.frame().evaluate(({command, spec}) => {
        const {bundle, installs} = window.versionFixture
        if (bundle.version !== command.expectedInstalledVersion || bundle.source !== command.expectedSource ||
            command.confirmDowngrade !== true) throw new Error('Expected an explicitly confirmed downgrade of the displayed package')
        installs.push(command.version)
        bundle.version = command.version
        bundle.source = 'file:' + spec
        return {bundle:bundle.name, version:bundle.version, application:'restart-required'}
      }, {command, spec})
      return route.fulfill({json:receipt})
    }
    if (routes.has(path)) {
      const response = await routes.get(path)(new Request(request.url(), {
        method: request.method(), headers: request.headers(), body: request.postData() ?? undefined,
      }))
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
    }
    return route.fulfill({ status: 404, body: '' })
  }
  await page.route('http://board.test/**', respond)
  await page.goto('http://board.test/')
  await checkCanvasInteractions(page, board, edge, writes)
  assert.equal(catalogReads, 0, 'Browsing the board must not contact the release catalog')
  const mobile = await browser.newPage({ viewport:{width:320,height:540}, hasTouch:true })
  mobile.setDefaultTimeout(5000)
  mobile.on('pageerror', onPageError)
  await mobile.route('http://board.test/**', respond)
  await mobile.goto('http://board.test/')
  const button = (scope, name) => scope.getByRole('button', {name, exact:true})
  const versions = button(mobile,'版本管理')
  const dialog = mobile.getByRole('dialog', {name:'版本管理'})
  const select = dialog.getByRole('combobox', {name:'选择版本'})
  offline = true
  for (const layout of ['网格','并排','画布']) {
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
  await checkCanvasTouch(mobile, writes)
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
  // Refresh shows the previous action disabled until the new catalog is ready.
  const prepareLatest = button(dialog,'准备正式包 0.0.5')
  await prepareLatest.and(dialog.locator('button:enabled')).waitFor()
  assert.equal(await pathField.count(), 0, 'Refreshing the catalog clears the previous package handoff')
  // Another window changed the origin of the same installed version since the latest read.
  await mobile.evaluate(() => { window.versionFixture.bundle.source = 'file:/fixture/updated.tgz' })
  await prepareLatest.tap()
  await dialog.getByRole('alert').filter({hasText:'安装来源或版本已经改变'}).waitFor()
  assert.deepEqual(prepared, ['0.0.3','0.0.1','0.0.5'])
  assert.deepEqual(await mobile.evaluate(() => window.versionFixture.installs), ['0.0.3'], 'Preparing a development package must never call native installation')
  await checkCanvasViewport(page, storage, board, writes)
  assert.deepEqual(errors, [])
  console.log('OK: unified canvas, real Host writes and three top-level layouts in Chrome ' + browser.version())
  console.log('OK: all three version entries on a 320px touch panel, on-demand reads, offline retry, missing asset, confirmed downgrade and activation receipt')
  console.log('OK: verified host path for development links, copy-ready field, no native install and stale source protection')
} finally {
  await browser.close()
}
