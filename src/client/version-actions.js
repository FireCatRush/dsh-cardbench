import { ROUTES } from '../shared/protocol.js'
import { compareReleaseToInstalled, isReleaseVersion } from '../shared/release-version.js'
import { newRequestId } from './request-id.js'
import { createTransport } from './transport.js'

const packageName = 'dsh-cardbench'
const releaseErrors = {
  release_catalog_unavailable: 'versionCatalogOffline',
  release_package_unavailable: 'versionPackageMissing',
  release_integrity_failed: 'versionIntegrity',
  release_cache_unavailable: 'versionCache',
}

function isLocalDirectory(bundle) {
  return /^(file|link):/i.test(bundle.source) && !/\.(tgz|tar\.gz)$/i.test(bundle.source)
}

export function createVersionActions(tr, getManager) {
  const { api } = createTransport(tr)
  let installing = false

  function manager() {
    const service = getManager()
    if (!service) throw new Error(tr('versionManagerUnavailable'))
    return service
  }

  async function readInstalled(service) {
    const result = await service.listBundles()
    if (!result.ok) throw new Error(result.error?.message || tr('versionManagerUnavailable'))
    const row = result.value.find(item => item.name === packageName)
    if (!row?.installed || row.availability !== 'profile' ||
        typeof row.version !== 'string' || !isReleaseVersion(row.version.split(/[+-]/, 1)[0])) {
      throw new Error(tr('versionManagerUnavailable'))
    }
    return row
  }

  async function releaseRequest(path, options) {
    try {
      return await api(path, { cache: 'no-store', ...options })
    } catch (error) {
      if (error.code === 'release_package_unavailable' && error.status === 502) error.message = tr('versionDownloadOffline')
      else if (Object.hasOwn(releaseErrors, error.code)) error.message = tr(releaseErrors[error.code])
      throw error
    }
  }

  async function readVersions({ signal } = {}) {
    const installed = await readInstalled(manager())
    signal?.throwIfAborted()
    try {
      const catalog = await releaseRequest(ROUTES.releaseVersions, { signal })
      if (!Array.isArray(catalog?.releases) ||
          !catalog.releases.every(row => isReleaseVersion(row?.version) && typeof row.installable === 'boolean')) {
        throw new Error(tr('errIncompleteResponse'))
      }
      return { ...catalog, installedVersion: installed.version, installedSource: installed.source,
        localDirectory: isLocalDirectory(installed) }
    } catch (error) {
      if (!signal?.aborted) error.installedVersion = installed.version
      throw error
    }
  }

  async function replace(version, options) {
    const { expectedInstalledVersion, confirmDowngrade, signal } = options
    const service = manager()
    const installed = await readInstalled(service)
    if (installed.version !== expectedInstalledVersion ||
        (Object.hasOwn(options, 'expectedSource') && options.expectedSource !== installed.source)) {
      throw new Error(tr('versionChanged'))
    }
    const direction = compareReleaseToInstalled(version, installed.version)
    if (!isLocalDirectory(installed) && (!direction || (direction < 0 && !confirmDowngrade))) {
      throw new Error(tr('versionReview'))
    }
    const prepared = await releaseRequest(ROUTES.releasePackage, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version }), signal,
    })
    if (prepared?.version !== version || typeof prepared.spec !== 'string' || !prepared.spec) {
      throw new Error(tr('errIncompleteResponse'))
    }
    const current = await readInstalled(service)
    if (current.version !== installed.version || current.source !== installed.source) throw new Error(tr('versionChanged'))
    signal?.throwIfAborted()
    // DSH cannot replace a development link in one transaction. Give its owner the verified
    // package before they release the link in Plugins, which also unloads this board.
    if (isLocalDirectory(current)) return { version, application: 'manual', spec: prepared.spec }
    const requestId = newRequestId()
    // After submission only the native manager can tell whether the package transaction completed.
    let reply
    try {
      reply = await service.installBundle(prepared.spec, {
        enabled: current.enabled, expected: { name: packageName, version }, requestId,
      })
    } catch { /* Recover the same request after a lost response. */ }
    if (!reply?.ok) {
      const diagnostic = reply?.error?.message
      try { reply = await service.waitForInstall(requestId) } catch { /* no receipt */ }
      if (!reply?.ok || !reply.value) {
        throw new Error([tr('versionReceiptUnknown'), diagnostic].filter(Boolean).join(' '))
      }
    }
    const result = reply.value
    if (result?.application !== 'applied' && result?.application !== 'restart-required') {
      const detail = result?.error?.code || result?.packageResult?.kind || result?.application
      throw new Error([tr('versionNativeFailure'), detail].filter(Boolean).join(' '))
    }
    if (result.bundle !== packageName || result.version !== version) throw new Error(tr('versionReceiptUnknown'))
    // HMR can replace the client connection immediately after the native transaction commits.
    let observed
    try { observed = await readInstalled(service) } catch { /* The native receipt still identifies the installed version. */ }
    if (observed && observed.version !== version &&
        !(result.application === 'restart-required' && observed.version === current.version)) {
      throw new Error(tr('versionChanged'))
    }
    return { version, application: result.application, installedSource: observed?.version === version ? observed.source : undefined }
  }

  async function installVersion(version, options = {}) {
    if (!isReleaseVersion(version)) throw new Error(tr('versionPackageMissing'))
    if (installing) throw new Error(tr('versionBusy'))
    installing = true
    try {
      const locks = globalThis.navigator?.locks
      if (!locks) return await replace(version, options)
      return await locks.request('cardbench:install-version', { ifAvailable: true }, lock => {
        if (!lock) throw new Error(tr('versionBusy'))
        return replace(version, options)
      })
    } finally {
      installing = false
    }
  }

  return { readVersions, installVersion }
}
