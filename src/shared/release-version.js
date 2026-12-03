/** Cardbench publishes stable packages under vMAJOR.MINOR.PATCH. */
export function isReleaseVersion(value) {
  return typeof value === 'string' && value.length <= 128 && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value)
}

/** Compare a stable release with an installed manifest, including snapshots with build metadata. */
export function compareReleaseToInstalled(version, installed) {
  const [current] = installed.split('+')
  const [core] = current.split('-')
  const target = version.split('.')
  const from = core.split('.')
  for (let i = 0; i < 3; i++) {
    if (target[i] !== from[i]) return target[i].length - from[i].length || (target[i] > from[i] ? 1 : -1)
  }
  return current.includes('-') ? 1 : 0
}
