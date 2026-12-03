/** Keep one conditional read open while visible. Fall back to polling if the Host omits wait support. */
export function watchBoard(load, { page = document, host = window, interval = 15000,
  verifyInterval = 300000, now = Date.now, random = Math.random } = {}) {
  let timer
  let request
  let active = true
  // Spread full reads across windows, including those mounted at the same time.
  const nextCheck = () => now() + verifyInterval * (0.8 + random() * 0.2)
  let verifyAt = nextCheck()
  function schedule(live) {
    clearTimeout(timer)
    if (active && page.visibilityState !== 'hidden') timer = setTimeout(refresh, live ? 0 : interval)
  }
  async function refresh() {
    if (!active || request || page.visibilityState === 'hidden') return
    const current = new AbortController()
    request = current
    let live = false
    const force = now() >= verifyAt
    if (force) verifyAt = nextCheck()
    try { live = await load({ background: true, signal: current.signal, watch: true, force }) }
    finally {
      if (request === current) { request = null; schedule(live) }
    }
  }
  function visibilityChanged() {
    if (page.visibilityState === 'hidden') {
      clearTimeout(timer)
      request?.abort()
      request = null
    } else reconnect()
  }
  function reconnect() {
    verifyAt = 0
    request?.abort()
    request = null
    void refresh()
  }
  page.addEventListener('visibilitychange', visibilityChanged)
  host.addEventListener('focus', refresh)
  host.addEventListener('online', reconnect)
  void refresh()
  return () => {
    active = false
    clearTimeout(timer)
    request?.abort()
    page.removeEventListener('visibilitychange', visibilityChanged)
    host.removeEventListener('focus', refresh)
    host.removeEventListener('online', reconnect)
  }
}
