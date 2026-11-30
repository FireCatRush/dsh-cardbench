/** Check a visible board for durable changes. Close the timer and request with the panel. */
export function watchBoard(load, { page = document, host = window, interval = 15000 } = {}) {
  let timer
  let request
  let active = true
  function schedule() {
    clearTimeout(timer)
    if (active && page.visibilityState !== 'hidden') timer = setTimeout(refresh, interval)
  }
  async function refresh() {
    if (!active || request || page.visibilityState === 'hidden') return
    const current = new AbortController()
    request = current
    try { await load({ background: true, signal: current.signal }) }
    finally {
      if (request === current) { request = null; schedule() }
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
