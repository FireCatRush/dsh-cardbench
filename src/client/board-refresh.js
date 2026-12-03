/** Keep one conditional read open while visible. Fall back to polling if the Host omits wait support. */
export function watchBoard(load, { page = document, host = window, interval = 15000 } = {}) {
  let timer
  let request
  let active = true
  function schedule(live) {
    clearTimeout(timer)
    if (active && page.visibilityState !== 'hidden') timer = setTimeout(refresh, live ? 0 : interval)
  }
  async function refresh() {
    if (!active || request || page.visibilityState === 'hidden') return
    const current = new AbortController()
    request = current
    let live = false
    try { live = await load({ background: true, signal: current.signal, watch: true }) }
    finally {
      if (request === current) { request = null; schedule(live) }
    }
  }
  function visibilityChanged() {
    if (page.visibilityState === 'hidden') {
      clearTimeout(timer)
      request?.abort()
      request = null
    } else void refresh()
  }
  page.addEventListener('visibilitychange', visibilityChanged)
  host.addEventListener('focus', refresh)
  void refresh()
  return () => {
    active = false
    clearTimeout(timer)
    request?.abort()
    page.removeEventListener('visibilitychange', visibilityChanged)
    host.removeEventListener('focus', refresh)
  }
}
