import { ROUTES } from '../shared/protocol.js'
import { compareReleaseToInstalled, installedRelease, isLocalDirectory, isReleaseVersion, RELEASE_PACKAGE } from '../shared/release-version.js'
import { newRequestId } from './request-id.js'
import { createTransport } from './transport.js'

const releaseErrors = {
  release_catalog_unavailable: 'versionCatalogOffline',
  release_package_unavailable: 'versionPackageMissing',
  release_integrity_failed: 'versionIntegrity',
  release_cache_unavailable: 'versionCache',
  release_manager_unavailable: 'versionManagerUnavailable',
  release_install_busy: 'versionBusy',
  release_install_changed: 'versionChanged',
  release_install_review: 'versionReview',
  release_receipt_unknown: 'versionReceiptUnknown',
}

export function createVersionActions(tr, getManager) {
  const { api } = createTransport(tr)

  function manager() {
    const service = getManager()
    if (!service) throw new Error(tr('versionManagerUnavailable'))
    return service
  }

  async function readInstalled(service) {
    const result = await service.listBundles()
    if (!result.ok) throw new Error(result.error?.message || tr('versionManagerUnavailable'))
    const row = installedRelease(result.value)
    if (!row) throw new Error(tr('versionManagerUnavailable'))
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

  function post(path, body, signal) {
    return releaseRequest(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
    })
  }

  async function installVersion(version, options = {}) {
    if (!isReleaseVersion(version)) throw new Error(tr('versionPackageMissing'))
    const { expectedInstalledVersion, confirmDowngrade = false, signal } = options
    const service = manager()
    const installed = await readInstalled(service)
    signal?.throwIfAborted()
    if (installed.version !== expectedInstalledVersion ||
        (Object.hasOwn(options, 'expectedSource') && installed.source !== options.expectedSource)) {
      throw new Error(tr('versionChanged'))
    }
    if (isLocalDirectory(installed)) {
      const prepared = await post(ROUTES.releasePackage, { version }, signal)
      if (prepared?.version !== version || typeof prepared.spec !== 'string' || !prepared.spec) {
        throw new Error(tr('errIncompleteResponse'))
      }
      const current = await readInstalled(service)
      if (current.version !== installed.version || current.source !== installed.source) throw new Error(tr('versionChanged'))
      signal?.throwIfAborted()
      return { version, application: 'manual', spec: prepared.spec }
    }
    const direction = compareReleaseToInstalled(version, installed.version)
    if (!direction || (direction < 0 && !confirmDowngrade)) throw new Error(tr('versionReview'))
    const requestId = newRequestId()
    let result
    try {
      result = await post(ROUTES.releaseInstall, {
        version, expectedInstalledVersion, expectedSource: installed.source, confirmDowngrade, requestId,
      }, signal)
    } catch (error) {
      if ((error.code && error.code !== 'release_receipt_unknown') || (error.status && error.status < 500)) throw error
      // The response may have been lost after dispatch. Recover only this request,
      // never submit the install twice. DSH forgets receipts once a request settles.
      try {
        const reply = await service.waitForInstall(requestId)
        if (reply?.ok) result = reply.value
      } catch { /* HMR can replace the connection. */ }
      if (!result) throw new Error(tr('versionReceiptUnknown'))
    }
    if (!result?.application) throw new Error(tr('versionReceiptUnknown'))
    if (result.application !== 'applied' && result.application !== 'restart-required') {
      const detail = result?.reason || result?.error?.code || result?.packageResult?.kind || result?.application
      throw new Error([tr('versionNativeFailure'), detail].filter(Boolean).join(' '))
    }
    if (result.bundle !== RELEASE_PACKAGE || result.version !== version) throw new Error(tr('versionReceiptUnknown'))
    let observed
    try { observed = await readInstalled(service) } catch { /* Native receipt remains valid during HMR. */ }
    if (observed && observed.version !== version &&
        !(result.application === 'restart-required' && observed.version === installed.version)) {
      throw new Error(tr('versionChanged'))
    }
    return { version, application: result.application, installedSource: observed?.version === version ? observed.source : undefined }
  }

  return { readVersions, installVersion }
}
