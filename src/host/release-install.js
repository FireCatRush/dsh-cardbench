import { ERRORS } from '../shared/protocol.js'
import { compareReleaseToInstalled, installedRelease, isLocalDirectory, isReleaseVersion, RELEASE_PACKAGE } from '../shared/release-version.js'
import { ReleaseError } from './release-sources.js'

// An install can reload this very plugin. Keep only active profile directories in
// the process, so the new module still observes work owned by the native manager.
const activeProfiles = globalThis[Symbol.for('dsh-cardbench.active-release-installs')] ??= new Set()

async function readCommand(request) {
  const input = await request.json().catch(() => null)
  const fields = ['version', 'expectedInstalledVersion', 'expectedSource', 'confirmDowngrade', 'requestId']
  if (!isReleaseVersion(input?.version) || typeof input.expectedInstalledVersion !== 'string' ||
      (input.expectedSource !== undefined && typeof input.expectedSource !== 'string') ||
      typeof input.confirmDowngrade !== 'boolean' || typeof input.requestId !== 'string' ||
      !/^[0-9a-f]{32}$/.test(input.requestId) || !Object.keys(input).every(key => fields.includes(key))) {
    throw new ReleaseError(400, ERRORS.invalid, 'Invalid release installation request.')
  }
  return input
}

export async function installRelease(ctx, request, packageFor, lifetime) {
  const input = await readCommand(request)
  const profile = ctx.get('profileContext')?.dir
  const manager = ctx.get('pluginManager')
  const gateway = ctx.get('typertGateway')
  // DSH admits only authenticated owners to an exact Fetch route. Forward the
  // native install through its Gateway using the browser peer supplied by DSH.
  const peer = ctx.connection.browserPeer
  if (!profile || !manager || !gateway || peer?.principal?.kind !== 'owner') {
    throw new ReleaseError(503, 'release_manager_unavailable', 'The profile installer is unavailable.')
  }
  if (activeProfiles.has(profile)) {
    throw new ReleaseError(409, 'release_install_busy', 'Another Cardbench installation is in progress.')
  }
  activeProfiles.add(profile)
  try {
    const { spec } = await packageFor(input.version)
    let current
    try { current = installedRelease(await manager.listBundles()) } catch {
      throw new ReleaseError(503, 'release_manager_unavailable', 'The profile inventory is unavailable.')
    }
    if (!current || current.version !== input.expectedInstalledVersion || current.source !== input.expectedSource ||
        isLocalDirectory(current)) {
      throw new ReleaseError(409, 'release_install_changed', 'Refresh the installed version and source.')
    }
    const direction = compareReleaseToInstalled(input.version, current.version)
    if (direction === 0 || (direction < 0 && !input.confirmDowngrade)) {
      throw new ReleaseError(409, 'release_install_review', 'Review the selected version and confirm a downgrade.')
    }
    // Closing the page or unloading before submission cancels the write. Once
    // submitted, the native result alone releases the profile, even during HMR.
    if (lifetime.aborted || request.signal.aborted) {
      throw new ReleaseError(409, 'release_install_changed', 'Installation was interrupted before submission.')
    }
    let result
    try {
      result = await gateway.invoke({
        namespace: 'pluginManager', method: 'installBundle', peer,
        args: { spec, options: { enabled: current.enabled, requestId: input.requestId,
          expected: { name: RELEASE_PACKAGE, version: input.version } } },
      })
    } catch {
      throw new ReleaseError(502, 'release_receipt_unknown', 'The native installation result is unavailable.')
    }
    return { application: result?.application, bundle: result?.bundle, version: result?.version,
      reason: result?.error?.code || result?.packageResult?.kind }
  } finally {
    activeProfiles.delete(profile)
  }
}
