import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { ERRORS, ROUTES } from '../shared/protocol.js'
import { isReleaseVersion } from '../shared/release-version.js'
import { installRelease } from './release-install.js'
import { filename, githubAssetHost, officialDownload, readReleaseAsset, readReleaseVersions,
  registryDownloads, ReleaseError } from './release-sources.js'

function cacheError() {
  return new ReleaseError(503, 'release_cache_unavailable', 'The Host could not use the Cardbench release cache.')
}

function hostHome(ctx) {
  const configured = ctx.get?.('profileContext')?.home
  if (typeof configured === 'string' && configured.trim()) return resolve(configured)
  const env = process.env.DSH_HOME
  if (!env?.trim()) return join(homedir(), '.dsh')
  if (env === '~') return homedir()
  return resolve(/^~[/\\]/.test(env) ? join(homedir(), env.slice(2)) : env)
}

async function cacheDirectory(home, sha256) {
  let directory = home
  // DSH_HOME itself may legitimately be a mount or link. Keep our own subtree under that location.
  await mkdir(directory, { recursive: true })
  for (const segment of ['cardbench', 'releases', sha256]) {
    directory = join(directory, segment)
    try {
      await mkdir(directory, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    if (!(await lstat(directory)).isDirectory()) throw cacheError()
  }
  return directory
}

async function validCachedFile(path, asset) {
  let stat
  try { stat = await lstat(path) } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  if (!stat.isFile()) throw cacheError()
  if (stat.size !== asset.size) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex') === asset.sha256
}

function unavailable() {
  return new ReleaseError(502, 'release_package_unavailable', 'The release package could not be downloaded.')
}

function integrityError() {
  return new ReleaseError(502, 'release_integrity_failed', 'The package did not match the official release digest and size.')
}

async function download({ url, allowed }, signal) {
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (!allowed(url) || url.username || url.password) break
    const response = await fetch(url.href, { redirect: 'manual', signal })
    if (response.status === 200 && response.body) return response
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) break
    url = new URL(location, url)
  }
  throw unavailable()
}

async function verifiedDownload(source, asset, directory, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
  let response
  try { response = await download(source, deadline) } catch { throw unavailable() }
  const temporary = join(directory, '.' + randomUUID() + '.part')
  let handle
  let complete = false
  try {
    handle = await open(temporary, 'wx', 0o600)
    const hash = createHash('sha256')
    let size = 0
    for await (const bytes of response.body) {
      size += bytes.length
      if (size > asset.size) throw integrityError()
      hash.update(bytes)
      try { await handle.writeFile(bytes) } catch { throw cacheError() }
    }
    if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw integrityError()
    await handle.close()
    complete = true
    return temporary
  } catch (error) {
    if (error instanceof ReleaseError) throw error
    throw handle ? unavailable() : cacheError()
  } finally {
    await response.body.cancel().catch(() => {})
    if (handle && !complete) {
      try { await handle.close() } finally { await unlink(temporary) }
    }
  }
}

async function prepare(ctx, version, asset, signal) {
  const directory = await cacheDirectory(hostHome(ctx), asset.sha256)
  const spec = join(directory, filename(version))
  if (await validCachedFile(spec, asset)) return { spec, version }

  let temporary
  for await (const source of registryDownloads(ctx.get?.('pluginManager'), version, signal)) {
    try {
      temporary = await verifiedDownload(source, asset, directory, signal)
      break
    } catch (error) {
      signal.throwIfAborted()
      if (error.code === 'release_cache_unavailable') throw error
    }
  }
  temporary ??= await verifiedDownload({ url: new URL(officialDownload(version)), allowed: githubAssetHost },
    asset, directory, signal)
  try {
    // Both filenames are on the same volume. Other profiles see only complete, verified bytes.
    await rename(temporary, spec)
  } catch (error) {
    // Windows can deny replacement when the other profile just published and opened its identical copy.
    if (!await validCachedFile(spec, asset)) throw error
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
  return { spec, version }
}

async function requestedVersion(request) {
  const input = await request.json().catch(() => null)
  if (!input || !isReleaseVersion(input.version) || Object.keys(input).length !== 1) {
    throw new ReleaseError(400, ERRORS.invalid, 'Supply only a stable version number.')
  }
  return input.version
}

/** Release preparation and installation are independent of the board domain. */
export function registerReleaseRoutes(ctx) {
  const lifetime = new AbortController()
  const pending = new Map()
  function packageFor(version) {
    let job = pending.get(version)
    if (!job) {
      job = readReleaseAsset(version, lifetime.signal)
        .then(asset => prepare(ctx, version, asset, lifetime.signal))
        .finally(() => pending.delete(version))
      pending.set(version, job)
    }
    return job
  }
  ctx.effect(() => () => lifetime.abort(), 'cardbench: release catalog lifecycle')
  for (const [path, method, run] of [
    [ROUTES.releaseVersions, 'GET', request => readReleaseVersions(AbortSignal.any([lifetime.signal, request.signal]))],
    [ROUTES.releasePackage, 'POST', async request => packageFor(await requestedVersion(request))],
    [ROUTES.releaseInstall, 'POST', request => installRelease(ctx, request, packageFor, lifetime.signal)],
  ]) {
    ctx.effect(() => ctx.connection.fetch.register({
      path, methods: [method], requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
        try { return Response.json(await run(request), { headers }) } catch (error) {
          const failure = error instanceof ReleaseError ? error : cacheError()
          return Response.json({ error: failure.code, message: failure.message }, { status: failure.status, headers })
        }
      },
    }), 'cardbench: route ' + path)
  }
}
