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
registerReleaseRoutes({ get: () => manager, effect: fn => dispose.push(fn()),
  connection: { fetch: { register: definition => routes.set(definition.path, definition.fetch) } } })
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
    if (address.includes('/releases/tags/')) return address.endsWith('/v' + version)
      ? Response.json(release(version)) : new Response(null, { status: 404 })
    if (address === registry + packageName) return Response.json(sameNameProject)
    if (address === mirrorFile) { mirrorRequests++; return new Response(mirror) }
    assert.equal(address, 'https://github.com/' + repo + '/releases/download/v' + version + '/' + packageName + '-' + version + '.tgz')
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

  let installations = 0
  let changeOnSecondRead = false
  let reads = 0
  let loseReply = false
  const service = {
    listBundles: async () => {
      if (changeOnSecondRead && ++reads === 2) row.version = '0.0.99'
      return envelope([{ ...row }])
    },
    installBundle: async (path, options) => {
      installations++
      assert.equal(path, spec)
      assert.deepEqual(options.expected, { name: packageName, version })
      assert.equal(options.enabled, true)
      if (loseReply) throw new Error('connection reset')
      row.version = version
      row.source = 'file:' + spec
      return envelope({ application: 'restart-required', bundle: packageName, version })
    },
    waitForInstall: async () => envelope(null),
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
  assert.equal(installations, 2)
  row.source = 'link:/workspace'
  row.version = version
  loseReply = false
  assert.equal((await actions.readVersions()).localDirectory, true)
  const linked = () => actions.installVersion(version, { expectedInstalledVersion: version })
  assert.deepEqual(await linked(), { version, application: 'manual', spec })
  await assert.rejects(actions.installVersion(version, { expectedInstalledVersion: version, expectedSource: 'link:/previous' }),
    /versionChanged/)
  assert.equal(installations, 2, 'preparing a release for a linked checkout must not start an installation')
  assert(compareReleaseToInstalled('0.0.4', '0.0.4-beta.1+local') > 0)
  assert.equal(compareReleaseToInstalled('0.0.4', '0.0.4+local'), 0)
} finally {
  for (const stop of dispose) if (typeof stop === 'function') stop()
  globalThis.fetch = previousFetch
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
}
console.log('OK: stable history, verified mirror and fallback, cache repair, concurrent preparation and native install receipts')
