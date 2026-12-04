import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerReleaseRoutes } from '../src/host/releases.js'
import { createVersionActions } from '../src/client/version-actions.js'
import { compareReleaseToInstalled } from '../src/shared/release-version.js'
import { ROUTES } from '../src/shared/protocol.js'

const bytes = Buffer.from('Cardbench fixture')
const digest = createHash('sha256').update(bytes).digest('hex')
const packageName = 'dsh-cardbench'
const registry = 'https://registry.example/'
const repo = 'FireCatRush/' + packageName
const version = '0.0.10'
const mirrorFile = registry + packageName + '/-/' + packageName + '-' + version + '.tgz'
function release(version, fields) {
  return { tag_name: 'v' + version, draft: false, prerelease: false,
    assets: [{ name: packageName + '-' + version + '.tgz', state: 'uploaded', size: bytes.length, digest: 'sha256:' + digest }],
    ...fields }
}

const previousHome = process.env.DSH_HOME
const previousFetch = globalThis.fetch
const home = await mkdtemp(join(tmpdir(), 'cardbench-release-test-'))
const routes = new Map()
const dispose = []
const manager = { registries: async () => ({ registry, fallbackRegistries: [] }) }
const gateway = {}
const browserPeer = { principal: { kind: 'owner' } }
const ctx = { get: name => ({ pluginManager: manager, typertGateway: gateway, profileContext: { dir: join(home, 'profile'), home } })[name],
  effect: fn => dispose.push(fn()), connection: { browserPeer, fetch: { register: definition => routes.set(definition.path, definition.fetch) } } }
registerReleaseRoutes(ctx)
const row = { name: packageName, version: '0.0.3', installed: true, enabled: true, availability: 'profile', source: 'file:/0.0.3.tgz' }
const envelope = value => ({ ok: true, value })
const packument = { name: packageName, repository: { url: 'git+https://github.com/' + repo + '.git' },
  versions: { [version]: { name: packageName, version, dist: { tarball: mirrorFile } } } }
let sameNameProject = packument
let mirror = bytes
let official = bytes
let mirrorRequests = 0
let officialRequests = 0
let corruptCatalog = false

async function request(path, options) {
  return routes.get(path)(new Request('http://board.local' + path, options))
}
const getPackage = data => request(ROUTES.releasePackage, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
})
try {
  process.env.DSH_HOME = home
  globalThis.fetch = async (input, options) => {
    const address = String(input)
    if (routes.has(address)) return request(address, options)
    if (address.startsWith('https://api.github.com/') && address.includes('?per_page')) {
      if (corruptCatalog) return new Response(null, { status: 503 })
      if (address.endsWith('page=1')) return Response.json([release('0.0.2'), release(version),
        release('0.0.42', { draft: true }), release('0.0.40', { prerelease: true }), release('0.0.44-beta.1')],
      { headers: { link: '<https://api.github.com/releases?page=2>; rel="next"' } })
      assert(address.endsWith('page=2'))
      return Response.json([release('0.0.9', { assets: [] }), release(version)])
    }
    if (address.includes('/releases/tags/')) {
      const tag = address.split('/v').at(-1)
      return [version, '0.0.8'].includes(tag) ? Response.json(release(tag)) : new Response(null, { status: 404 })
    }
    if (address === registry + packageName) return Response.json(sameNameProject)
    if (address === mirrorFile) { mirrorRequests++; return new Response(mirror) }
    assert([version, '0.0.8'].some(v => address === 'https://github.com/' + repo + '/releases/download/v' + v + '/' + packageName + '-' + v + '.tgz'))
    officialRequests++
    return new Response(official)
  }
  const catalog = await (await request(ROUTES.releaseVersions)).json()
  assert.deepEqual(catalog.releases, [{ version, installable: true }, { version: '0.0.9', installable: false },
    { version: '0.0.2', installable: true }])
  assert.equal(catalog.latestVersion, version)
  for (const invalid of [{ version: '../bad' }, { version, url: mirrorFile }, { version: '0.0.12-beta.1' }]) {
    assert.equal((await getPackage(invalid)).status, 400)
  }
  assert.equal((await getPackage({ version: '0.0.9' })).status, 404)
  const installs = await Promise.all([getPackage({ version }), getPackage({ version })])
  assert(installs.every(result => result.ok))
  const [{ spec }, second] = await Promise.all(installs.map(r => r.json()))
  assert.equal(second.spec, spec)
  assert.deepEqual(await readFile(spec), bytes)
  assert.equal(mirrorRequests, 1)
  assert.equal(officialRequests, 0)

  await writeFile(spec, 'damaged local cache')
  mirror = Buffer.alloc(bytes.length)
  assert.equal((await getPackage({ version })).status, 200)
  assert.deepEqual(await readFile(spec), bytes)
  assert.equal(officialRequests, 1)
  await rm(spec)
  sameNameProject = { ...packument, repository: 'unrelated/repo' }
  official = Buffer.alloc(bytes.length)
  const refused = await getPackage({ version })
  assert.equal((await refused.json()).error, 'release_integrity_failed')
  assert.equal(mirrorRequests, 2)
  await assert.rejects(readFile(spec), { code: 'ENOENT' })
  official = bytes

  let changeOnSecondRead = false
  let reads = 0
  let loseReply = false
  manager.listBundles = async () => {
    if (changeOnSecondRead && ++reads === 2) row.version = '0.0.99'
    return [{ ...row }]
  }
  const service = { listBundles: async () => envelope(await manager.listBundles()), waitForInstall: async () => envelope(null) }
  const nativeCalls = []
  let entered, finishInstall
  gateway.invoke = async ({ namespace, method, peer, args: { spec: path, options } }) => {
    assert.equal(namespace, 'pluginManager')
    assert.equal(method, 'installBundle')
    assert.equal(peer, browserPeer)
    assert.equal(options.expected.name, packageName)
    assert(path.endsWith(packageName + '-' + options.expected.version + '.tgz'))
    assert.deepEqual(await readFile(path), bytes)
    assert.equal(options.enabled, true)
    assert.match(options.requestId, /^[0-9a-f]{32}$/)
    nativeCalls.push(options.expected.version)
    entered?.resolve()
    await finishInstall?.promise
    if (loseReply) throw new Error('connection reset')
    row.version = options.expected.version
    row.source = 'file:' + path
    return { application: 'restart-required', bundle: packageName, version: row.version }
  }
  const actions = createVersionActions(key => key, () => service)
  const options = { expectedInstalledVersion: row.version }
  assert.equal((await actions.readVersions()).installedVersion, row.version)
  corruptCatalog = true
  await assert.rejects(actions.readVersions(), error => error.message === 'versionCatalogOffline' && error.installedVersion === row.version)
  corruptCatalog = false
  assert.equal((await actions.installVersion(version, options)).application, 'restart-required')
  row.version = options.expectedInstalledVersion
  changeOnSecondRead = true
  await assert.rejects(actions.installVersion(version, options), /versionChanged/)
  changeOnSecondRead = false
  await assert.rejects(actions.installVersion(version, { expectedInstalledVersion: row.version }), /versionReview/)
  loseReply = true
  await assert.rejects(actions.installVersion(version, { expectedInstalledVersion: row.version, confirmDowngrade: true }), /versionReceiptUnknown/)
  assert.equal(nativeCalls.length, 2)
  row.source = 'link:/workspace'
  row.version = version
  loseReply = false
  assert.equal((await actions.readVersions()).localDirectory, true)
  const linked = () => actions.installVersion(version, { expectedInstalledVersion: version })
  assert.deepEqual(await linked(), { version, application: 'manual', spec })
  await assert.rejects(actions.installVersion(version, { expectedInstalledVersion: version, expectedSource: 'link:/previous' }),
    /versionChanged/)
  assert.equal(nativeCalls.length, 2, 'preparing a release for a linked checkout must not start an installation')
  row.version = '0.0.4'
  row.source = 'file:/0.0.4.tgz'
  const baseline = { expectedInstalledVersion: row.version, expectedSource: row.source }
  const otherClient = createVersionActions(key => key, () => service)
  entered = Promise.withResolvers()
  finishInstall = Promise.withResolvers()
  const fixtureFetch = globalThis.fetch
  const recovering = Promise.withResolvers()
  let runningResponse, runningId
  globalThis.fetch = (path, options) => {
    if (path !== ROUTES.releaseInstall || runningResponse) return fixtureFetch(path, options)
    runningId = JSON.parse(options.body).requestId
    runningResponse = fixtureFetch(path, options)
    return entered.promise.then(() => new Response(null, { status: 504 }))
  }
  service.waitForInstall = async id => {
    assert.equal(id, runningId)
    recovering.resolve()
    return envelope(await (await runningResponse).json())
  }
  const first = actions.installVersion(version, baseline)
  await recovering.promise
  globalThis.fetch = fixtureFetch
  await assert.rejects(otherClient.installVersion('0.0.8', baseline), /versionBusy/)
  // Drop the route that owns the install and load a fresh module, as during HMR.
  // Its native transaction must still exclude another browser until settlement.
  for (const stop of dispose.splice(0)) if (typeof stop === 'function') stop()
  const { installRelease: reloaded } = await import('../src/host/release-install.js?reload')
  const command = { version: '0.0.8', ...baseline, confirmDowngrade: false, requestId: '1'.repeat(32) }
  const installRequest = data => new Request('http://board.local' + ROUTES.releaseInstall, {
    method: 'POST', body: JSON.stringify(data),
  })
  await assert.rejects(reloaded(ctx, installRequest(command), () => assert.fail('profile must remain busy'),
    new AbortController().signal), { code: 'release_install_busy' })
  registerReleaseRoutes(ctx)
  finishInstall.resolve()
  assert.equal((await first).version, version)
  const stale = await routes.get(ROUTES.releaseInstall)(installRequest(command))
  assert.equal((await stale.json()).error, 'release_install_changed')
  const fresh = { ...command, expectedInstalledVersion: row.version, expectedSource: row.source }
  const unconfirmed = await routes.get(ROUTES.releaseInstall)(installRequest(fresh))
  assert.equal((await unconfirmed.json()).error, 'release_install_review')
  assert.deepEqual(nativeCalls, [version, version, version], 'the other client did not install an unconfirmed downgrade')
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(reloaded(ctx, installRequest({ ...fresh, confirmDowngrade: true }), async () => ({ spec }),
    aborted.signal), { code: 'release_install_changed' })
  assert.equal(nativeCalls.length, 3, 'unloading before native dispatch releases the reservation without installing')
  assert.equal((await otherClient.installVersion('0.0.8', { ...fresh, confirmDowngrade: true })).version, '0.0.8')
  assert.equal(nativeCalls.length, 4)
  assert(compareReleaseToInstalled('0.0.4', '0.0.4-beta.1+local') > 0)
  assert.equal(compareReleaseToInstalled('0.0.4', '0.0.4+local'), 0)
} finally {
  for (const stop of dispose) if (typeof stop === 'function') stop()
  globalThis.fetch = previousFetch
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
}
console.log('OK: verified release packages, native install receipts, profile-wide exclusion through HMR and confirmed downgrades')
