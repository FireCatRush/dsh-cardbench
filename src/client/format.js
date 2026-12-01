export function createFormatters(tr) {
  const KIND_COLORS = {
    idea: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))',
    reminder: 'var(--dsw-alias-state-warn-primary)',
    reference: 'var(--dsw-alias-state-done-primary, var(--dsw-alias-state-idle-primary))',
  }

  function kindColor(kind) {
    return KIND_COLORS[kind] ?? 'var(--dsw-alias-border-l2)'
  }

  function kindLabel(kind) {
    const key = `kind.${kind}`
    const label = tr(key)
    return label === key ? kind : label
  }

  function relTime(iso) {
    const at = Date.parse(iso)
    if (!Number.isFinite(at)) return ''
    const delta = Date.now() - at
    if (delta < 60 * 1000) return tr('justNow')
    if (delta < 60 * 60 * 1000) return tr('minutesAgo').replace('{n}', String(Math.floor(delta / 60000)))
    if (delta < 24 * 60 * 60 * 1000) return tr('hoursAgo').replace('{n}', String(Math.floor(delta / 3600000)))
    if (delta < 7 * 24 * 60 * 60 * 1000) return tr('daysAgo').replace('{n}', String(Math.floor(delta / 86400000)))
    try {
      return new Date(at).toLocaleDateString()
    } catch {
      return ''
    }
  }
  return { kindColor, kindLabel, relTime }
}
