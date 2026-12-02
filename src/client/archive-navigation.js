function archiveClearedPanel(layout, workspaces, sessionId) {
  return layout.panelInfo.getSnapshot().activePanelId === null &&
    workspaces.getSnapshot()?.archivedSessionIds?.includes(sessionId) === true
}

// DSH releases mainView before clearing the panel, including for archives from another window.
export function watchExternalSessionArchives(layout, workspaces, sessions, host = globalThis.window) {
  if (!host || !layout?.panelInfo || !workspaces?.subscribe || !sessions?.subscribe) return
  let boardSession
  let disposed = false
  let queued = false
  let suspended = false
  let rearmTimer

  function inspect() {
    queued = false
    if (disposed || suspended) return
    const panel = layout.panelInfo.getSnapshot().activePanelId
    if (!boardSession && panel !== 'cardbench') return
    const { byId } = sessions.getSnapshot()
    if (panel === 'cardbench') {
      if (byId[boardSession]?.retainedBy?.mainView > 0) return
      const selected = Object.values(byId).find(row => row.retainedBy?.mainView > 0)
      boardSession = selected && workspaces.getSnapshot()?.archivedSessionIds?.includes(selected.id) === false
        ? selected.id : undefined
      return
    }
    const previous = boardSession
    boardSession = undefined
    if (previous && archiveClearedPanel(layout, workspaces, previous) &&
      !Object.values(byId).some(row => row.retainedBy?.mainView > 0)) {
      layout.selectPanel('cardbench')
    }
  }

  function schedule() {
    if (disposed || queued || suspended || (!boardSession && layout.panelInfo.getSnapshot().activePanelId !== 'cardbench')) return
    queued = true
    queueMicrotask(inspect)
  }
  function onPanel() {
    const panel = layout.panelInfo.getSnapshot().activePanelId
    if (panel !== null && panel !== 'cardbench') boardSession = undefined
    schedule()
  }
  function suspend() {
    if (!suspended && !boardSession && layout.panelInfo.getSnapshot().activePanelId !== 'cardbench') return
    clearTimeout(rearmTimer)
    boardSession = undefined
    suspended = true
  }
  function resume() {
    if (!suspended && !boardSession && layout.panelInfo.getSnapshot().activePanelId !== 'cardbench') return
    suspend()
    // Let the original gesture and its navigation finish before remembering a selection again.
    rearmTimer = setTimeout(() => { suspended = false; inspect() }, 0)
  }
  const cancelEvents = ['pointerdown', 'keydown']
  const resumeEvents = ['pointerup', 'pointercancel', 'keyup', 'click']
  const stop = [layout.panelInfo.subscribe(onPanel), workspaces.subscribe(schedule), sessions.subscribe(schedule)]
  for (const event of cancelEvents) host.addEventListener(event, suspend, true)
  for (const event of resumeEvents) host.addEventListener(event, resume, true)
  host.addEventListener('blur', suspend)
  host.addEventListener('pagehide', suspend)
  host.addEventListener('focus', resume)
  inspect()
  return () => {
    disposed = true
    clearTimeout(rearmTimer)
    for (const unsubscribe of stop) unsubscribe()
    for (const event of cancelEvents) host.removeEventListener(event, suspend, true)
    for (const event of resumeEvents) host.removeEventListener(event, resume, true)
    host.removeEventListener('blur', suspend)
    host.removeEventListener('pagehide', suspend)
    host.removeEventListener('focus', resume)
  }
}

const archiveNavigation = new WeakMap()

/** Drop even the brief post-acknowledgement guard when the panel or plugin leaves. */
export function stopArchiveNavigation(services) {
  for (const stop of archiveNavigation.get(services) ?? []) stop()
}

/** DSH can switch to its empty conversation when it archives the selected session. */
export function keepBoardOnArchive(services, sessionIds, host = globalThis.window) {
  const layout = services.layout
  const workspaces = services.workspaces?.list
  if (!host || !sessionIds.length || layout?.panelInfo?.getSnapshot().activePanelId !== 'cardbench' || !workspaces) return
  const byId = services.sessions?.list?.getSnapshot()?.byId
  // DSH's workspace tree marks the selection with the mainView retention owner.
  const current = sessionIds.find(id => byId?.[id]?.retainedBy?.mainView > 0)
  if (!current || workspaces.getSnapshot()?.archivedSessionIds?.includes(current) !== false) return

  let watching = true
  const active = archiveNavigation.get(services) ?? new Set()
  archiveNavigation.set(services, active)
  active.add(stop)
  const inputs = ['pointerdown', 'keydown', 'pagehide']
  const disposers = []
  function stop() {
    if (!watching) return
    watching = false
    active.delete(stop)
    if (!active.size) archiveNavigation.delete(services)
    for (const dispose of disposers.splice(0)) dispose()
    for (const input of inputs) host.removeEventListener(input, stop, true)
    host.removeEventListener('blur', stop)
  }
  function check() {
    if (!watching) return
    if (services.layout !== layout) { stop(); return }
    const selected = layout.panelInfo.getSnapshot().activePanelId
    if (selected === 'cardbench') return
    if (selected !== null) { stop(); return }
    if (archiveClearedPanel(layout, workspaces, current)) {
      stop()
      layout.selectPanel('cardbench')
    }
  }
  // Both public stores may notify during one DSH navigation. Read their settled snapshots.
  const inspect = () => queueMicrotask(check)
  disposers.push(layout.panelInfo.subscribe(inspect), workspaces.subscribe(inspect))
  for (const input of inputs) host.addEventListener(input, stop, true)
  // A removed note can blur its focused button. Only a top-level blur leaves the window.
  host.addEventListener('blur', stop)
  // The workspace feed can arrive just after the HTTP acknowledgment.
  return (immediate = false) => {
    if (!watching) return
    if (immediate) { stop(); return }
    const timer = setTimeout(stop, 2000)
    disposers.push(() => clearTimeout(timer))
  }
}
