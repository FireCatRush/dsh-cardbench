/** Sources for official builds of this package. All addresses originate on the Host. */
import { compareReleaseToInstalled, isReleaseVersion } from '../shared/release-version.js'

const PACKAGE_NAME = 'dsh-cardbench'
const REPOSITORY = 'FireCatRush/' + PACKAGE_NAME
const RELEASE_API = 'https://api.github.com/repos/' + REPOSITORY + '/releases'
const HEADERS = { accept: 'application/vnd.github+json', 'user-agent': PACKAGE_NAME, 'x-github-api-version': '2022-11-28' }

export function filename(version) {
  return PACKAGE_NAME + '-' + version + '.tgz'
}

export function officialDownload(version) {
  return 'https://github.com/' + REPOSITORY + '/releases/download/v' + version + '/' + filename(version)
}

export class ReleaseError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function officialRelease(entry) {
  if (!entry || entry.draft || entry.prerelease || typeof entry.tag_name !== 'string' || !entry.tag_name.startsWith('v')) return null
  const version = entry.tag_name.slice(1)
  if (!isReleaseVersion(version)) return null
  const asset = Array.isArray(entry.assets)
    ? entry.assets.find(item => item?.name === filename(version) && item.state === 'uploaded') : undefined
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(asset?.digest)?.[1].toLowerCase()
  const size = asset?.size
  return { version, asset: sha256 && Number.isSafeInteger(size) && size > 0 ? { sha256, size } : null }
}

async function githubJson(url, signal, allowMissing = false) {
  try {
    const response = await fetch(url, { headers: HEADERS, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) })
    if (!response.ok) {
      await response.body?.cancel()
      if (allowMissing && response.status === 404) return {}
      throw new Error('HTTP ' + response.status)
    }
    return { value: await response.json(), link: response.headers.get('link') }
  } catch {
    throw new ReleaseError(502, 'release_catalog_unavailable', 'The official release catalog could not be read.')
  }
}

export async function readReleaseVersions(signal) {
  const versions = new Map()
  for (let page = 1; ; page++) {
    const { value, link } = await githubJson(RELEASE_API + '?per_page=100&page=' + page, signal)
    if (!Array.isArray(value)) throw new ReleaseError(502, 'release_catalog_unavailable', 'Invalid release catalog.')
    for (const entry of value) {
      const release = officialRelease(entry)
      if (release) versions.set(release.version, { version: release.version, installable: Boolean(release.asset) })
    }
    if (!link?.match(/;\s*rel="next"/)) break
  }
  const releases = [...versions.values()].sort((a, b) => compareReleaseToInstalled(b.version, a.version))
  return { releases, latestVersion: releases[0]?.version ?? null, source: 'github' }
}

export async function readReleaseAsset(version, signal) {
  const { value } = await githubJson(RELEASE_API + '/tags/v' + version, signal, true)
  const release = officialRelease(value)
  if (release?.version === version && release.asset) return release.asset
  throw new ReleaseError(404, 'release_package_unavailable', 'This release has no verifiable installation package.')
}

function sameProject(repository) {
  const raw = typeof repository === 'string' ? repository : repository?.url
  if (typeof raw !== 'string') return false
  const path = raw.replace(/^(?:git\+)?https?:\/\/github\.com\/|^git:\/\/github\.com\/|^(?:git\+)?ssh:\/\/git@github\.com\/|^git@github\.com:|^github:/i, '')
  return path.replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase() === REPOSITORY.toLowerCase()
}

function registryUrl(value) {
  if (!value || !URL.canParse(value)) return null
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

function mirrorHostAllowed(url, registry) {
  return url.origin === registry.origin || (url.protocol === 'https:' &&
    (url.hostname === 'registry.npmjs.org' || url.hostname.endsWith('.npmmirror.com') || url.hostname === 'npmmirror.com'))
}

/** A registry may provide the bytes; only the SHA-256 on the official Release authorizes them. */
export async function* registryDownloads(manager, version, signal) {
  let config
  try { config = await manager?.registries?.() } catch { return }
  if (!config) return
  const urls = [config.registry ?? config.resolved, ...(config.fallbackRegistries ?? [])]
  const seen = new Set()
  for (const raw of urls) {
    const registry = registryUrl(raw)
    if (!registry || seen.has(registry.href)) continue
    seen.add(registry.href)
    try {
      const response = await fetch(new URL(PACKAGE_NAME, registry).href, { redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]) })
      if (!response.ok) { await response.body?.cancel(); continue }
      const packument = await response.json()
      const entry = packument?.versions?.[version]
      if (packument.name !== PACKAGE_NAME || entry?.name !== PACKAGE_NAME || entry.version !== version ||
          !sameProject(entry.repository ?? packument.repository) || !URL.canParse(entry.dist?.tarball)) continue
      const url = new URL(entry.dist.tarball)
      if (url.username || url.password || !mirrorHostAllowed(url, registry)) continue
      yield { url, allowed: target => mirrorHostAllowed(target, registry) }
    } catch {
      signal.throwIfAborted()
    }
  }
}

export function githubAssetHost(url) {
  return url.protocol === 'https:' && ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname) &&
    (url.port === '' || url.port === '443')
}
