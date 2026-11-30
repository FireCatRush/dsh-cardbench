/** DSH can switch to its empty conversation when it archives the selected session. */
export function keepBoardOnArchive(services, sessionIds, host = globalThis.window) {
  const layout = services.layout
  const workspaces = services.workspaces?.list
  if (!sessionIds.length || layout?.panelInfo?.getSnapshot().activePanelId !== 'cardbench' || !workspaces) return
  const byId = services.sessions?.list.getSnapshot().byId
  // DSH's workspace tree marks the selection with the mainView retention owner.
  const current = sessionIds.find(id => byId?.[id]?.retainedBy?.mainView > 0)
  if (!current || workspaces.getSnapshot().archivedSessionIds.includes(current)) return

  let watching = true
  const inputs = ['pointerdown', 'keydown', 'pagehide']
  const disposers = []
  function stop() {
    watching = false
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
    const archived = workspaces.getSnapshot().archivedSessionIds
    if (archived.includes(current)) {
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
  return () => {
    if (!watching) return
    const timer = setTimeout(stop, 2000)
    disposers.push(() => clearTimeout(timer))
  }
}
