export function createTransport(tr) {
  async function api(path, options) {
    let response
    try {
      response = await fetch(path, options)
    } catch (error) {
      if (options?.signal?.aborted) throw error
      const failure = new Error(tr('errNetwork'))
      failure.cause = error
      throw failure
    }
    let data = null
    try {
      data = await response.json()
    } catch (error) {
      if (options?.signal?.aborted) throw error
      /* a non-JSON body is reported through the status below */
    }
    if (!response.ok) {
      const failure = new Error(response.status === 401 ? tr('errAuth') : (data?.message || data?.error || `HTTP ${response.status}`))
      failure.status = response.status
      failure.code = data?.error
      failure.data = data
      throw failure
    }
    return data
  }

  function messageOf(error) {
    if (error?.status === 401) return tr('errAuth')
    if (error?.code === 'storage_unavailable') {
      return error?.data?.detail ? `${tr('errStorage')}：${error.data.detail}` : tr('errStorage')
    }
    if (error?.code === 'stale_revision') return tr('errStale')
    return error?.message || tr('errGeneric')
  }

  return { api, messageOf }
}
