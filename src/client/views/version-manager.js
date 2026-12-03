import { createBoardIcon } from './board-icon.js'
import { compareReleaseToInstalled } from '../../shared/release-version.js'

export function createVersionManager({ React, tr, readVersions, installVersion }) {
  const h = React.createElement
  const Icon = createBoardIcon(React)
  const withVersion = (key, version) => tr(key).replace('{version}', () => version)

  return function VersionManager() {
    const dialog = React.useRef(null)
    const trigger = React.useRef(null)
    const closeButton = React.useRef(null)
    const packagePath = React.useRef(null)
    const reading = React.useRef(null)
    const installing = React.useRef(false)
    const titleId = React.useId()
    const [catalog, setCatalog] = React.useState(null)
    const [installed, setInstalled] = React.useState('')
    const [version, setVersion] = React.useState('')
    const [confirmed, setConfirmed] = React.useState(false)
    const [phase, setPhase] = React.useState('idle')
    const [error, setError] = React.useState('')
    const [receipt, setReceipt] = React.useState(null)

    React.useEffect(() => () => reading.current?.abort(), [])
    React.useEffect(() => {
      if (dialog.current?.open && receipt?.application === 'manual') packagePath.current?.focus()
    }, [receipt])

    async function load(refresh = false) {
      if (installing.current) return
      reading.current?.abort()
      const request = new AbortController()
      reading.current = request
      setPhase('loading')
      setConfirmed(false)
      setError('')
      if (refresh) setReceipt(null)
      try {
        const data = await readVersions({ signal: request.signal })
        if (request.signal.aborted) return
        setCatalog(data)
        setInstalled(data.installedVersion)
        setReceipt(previous => {
          if (previous?.application === 'manual') {
            return data.localDirectory && previous.fromVersion === data.installedVersion && previous.fromSource === data.installedSource &&
              data.releases.some(row => row.version === previous.version && row.installable) ? previous : null
          }
          return previous?.version === data.installedVersion ? previous : null
        })
        setVersion(previous => data.releases.some(row => row.version === previous)
          ? previous : data.latestVersion || data.releases[0]?.version || '')
        setPhase('ready')
      } catch (failure) {
        if (request.signal.aborted) return
        if (failure.installedVersion) setInstalled(failure.installedVersion)
        setReceipt(null)
        setCatalog(null)
        setVersion('')
        setError(failure.message || tr('errGeneric'))
        setPhase('readError')
      } finally {
        if (reading.current === request) reading.current = null
      }
    }

    function open() {
      dialog.current.showModal()
      closeButton.current.focus()
      if (!installing.current) void load()
    }

    function closed() {
      reading.current?.abort()
      setConfirmed(false)
      trigger.current?.focus({ preventScroll: true })
    }

    const release = catalog?.releases.find(row => row.version === version)
    const direction = release ? compareReleaseToInstalled(version, installed) : 0
    const changing = phase === 'installing'
    const downgrade = direction < 0
    const linked = catalog?.localDirectory
    const manual = receipt?.application === 'manual'
    const sameVersion = direction === 0 && !linked
    const actionLabel = linked ? 'prepareRelease' : downgrade ? 'switchVersion' : 'upgradeVersion'
    const canInstall = phase === 'ready' && release && release.installable !== false && !sameVersion && !manual && (linked || !downgrade || confirmed)
    async function install() {
      if (!canInstall || reading.current || installing.current) return
      installing.current = true
      setPhase('installing')
      setError('')
      setReceipt(null)
      try {
        const result = await installVersion(version, {
          expectedInstalledVersion: installed, confirmDowngrade: downgrade && confirmed,
          ...(catalog.installedSource === undefined ? {} : { expectedSource: catalog.installedSource }),
        })
        if (result.application === 'manual') {
          setReceipt({ ...result, fromVersion: installed, fromSource: catalog.installedSource })
        } else {
          setReceipt(result)
          setInstalled(result.version)
          setCatalog(previous => ({ ...previous, installedSource: result.installedSource, localDirectory: false }))
        }
        setPhase('ready')
      } catch (failure) {
        setError(failure.message || tr('errGeneric'))
        setPhase('installError')
      } finally {
        setConfirmed(false)
        installing.current = false
      }
    }

    return h(React.Fragment, null,
      h('button', { ref: trigger, type: 'button', className: 'cb-tool-btn cb-version-trigger',
        'aria-haspopup': 'dialog', 'aria-label': tr('versionManager'), title: tr('versionManager'), onClick: open },
        h(Icon, { name: 'versions' }), h('span', null, tr('versions'))),
      h('dialog', { ref: dialog, className: 'cb-archive-dialog cb-version-dialog', 'aria-labelledby': titleId,
        onClose: closed, onKeyDown: event => event.stopPropagation() },
        h('header', null, h('h2', { id: titleId }, tr('versionManager')),
          h('button', { type: 'button', ref: closeButton, className: 'cb-icon-btn', 'aria-label': tr('close'),
            title: tr('close'), onClick: () => dialog.current.close() }, '✕')),
        installed && h('dl', { className: 'cb-version-facts' },
          h('div', null, h('dt', null, tr('installedVersion')), h('dd', null, installed)),
          catalog && h('div', null, h('dt', null, tr('latestRelease')), h('dd', null, catalog.latestVersion || tr('noReleases')))),
        linked && h('p', null, tr('localDirectoryVersion')),
        catalog?.releases.length > 0 && h('label', { className: 'cb-version-select' }, tr('chooseVersion'),
          h('select', { value: version, disabled: changing || phase === 'loading',
            onChange: event => { setVersion(event.target.value); setConfirmed(false); setReceipt(null) } },
          catalog.releases.map(row => h('option', { key: row.version, value: row.version }, row.version)))),
        release?.installable === false && h('p', { role: 'status' }, tr('missingVersionAsset')),
        downgrade && release.installable !== false && h('div', { className: 'cb-version-downgrade' },
          h('p', { id: titleId + '-compatibility' }, tr(version === '0.0.1' ? 'downgradeV1Hint' : 'downgradeHint')),
          ['0.0.1','0.0.2','0.0.3'].includes(version) && h('p', null, tr('oldVersionUpdates')),
          !linked && h('label', null, h('input', { type: 'checkbox', checked: confirmed, 'aria-describedby': titleId + '-compatibility', disabled: changing || phase !== 'ready',
            onChange: event => setConfirmed(event.target.checked) }), withVersion('confirmDowngrade', version))),
        h('div', { role: 'status' }, phase === 'loading' ? tr('loadingVersions')
          : changing ? withVersion(linked ? 'preparingRelease' : 'installingVersion', version)
          : receipt ? withVersion(manual ? 'releasePrepared' : 'versionInstalled', receipt.version) : ''),
        error && h('p', { role: 'alert', className: 'cb-note-error' }, tr(phase !== 'installError' ? 'readVersionsFailed'
          : linked ? 'prepareReleaseFailed' : 'installVersionFailed'), ' ', error),
        manual && h(React.Fragment, null,
          h('p', { id: titleId + '-manual' }, tr('manualInstallSteps')),
          h('label', { className: 'cb-version-select' }, tr('hostPackagePath'),
            h('input', { ref: packagePath, type: 'text', readOnly: true, value: receipt.spec, dir: 'ltr',
              'aria-describedby': titleId + '-manual', onFocus: event => event.currentTarget.select(),
              onClick: event => event.currentTarget.select() }))),
        receipt && !manual && h('p', { className: 'cb-version-activation' }, tr(receipt.application === 'applied' ? 'versionActivation' : 'versionRestart')),
        h('div', { className: 'cb-confirm-actions' },
          h('button', { type: 'button', className: 'cb-btn', disabled: changing || phase === 'loading',
            onClick: () => void load(true) }, tr('refreshVersions')),
          version && !manual && h('button', { type: 'button', className: 'cb-btn cb-btn-primary', disabled: !canInstall, onClick: install },
            sameVersion ? tr('alreadyInstalled') : withVersion(actionLabel, version)))))
  }
}
