/** Clip to a UTF-16 length budget, keeping surrogate pairs intact at the cut. */
export function truncate(value, limit, { ellipsis = true } = {}) {
  if (limit <= 0) return ''
  if (value.length <= limit) return value
  const suffix = ellipsis ? '…' : ''
  return value.slice(0, limit - suffix.length).replace(/[\uD800-\uDBFF]$/u, '') + suffix
}
