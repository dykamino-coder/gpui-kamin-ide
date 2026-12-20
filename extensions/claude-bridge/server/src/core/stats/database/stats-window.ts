export type Range = 'all' | '30d' | '7d'

/** Hour-aligned start of a rolling window, as a TIMESTAMP literal. */
export function rangeStart(range: Range, now = Date.now()): string | null {
  const days = range === '7d' ? 7 : range === '30d' ? 30 : null
  if (days == null) return null
  const ms = Math.floor((now - days * 86_400_000) / 3_600_000) * 3_600_000
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
}

export function zoneOffset(minutes = 0): number {
  return Math.max(-840, Math.min(840, Math.trunc(minutes)))
}

interface ViewerZone {
  tz?: string | null
  tzOffsetMin?: number
}

// UTC has no transitions. Avoid a full history probe for fractional offsets
// and ICU conversion of every bucket when the viewer already uses UTC.
export function cardZone({ tz, tzOffsetMin }: ViewerZone): string | number {
  if (!tz || !/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(tz)) return zoneOffset(tzOffsetMin)
  if (tz === 'UTC' || tz === 'Etc/UTC') return 0
  try {
    return new Intl.DateTimeFormat('en', { timeZone: tz }).resolvedOptions().timeZone
  } catch {
    return zoneOffset(tzOffsetMin)
  }
}

/** The rolling range moves hourly. The heatmap moves at local midnight,
 * including in zones whose midnight falls between UTC hours. */
export function cardWindow(range: Range, now: number, zone: string | number): string {
  const day =
    typeof zone === 'string'
      ? new Date(now).toLocaleDateString('en-CA', { timeZone: zone })
      : Math.floor((now - zone * 60_000) / 86_400_000)
  return range === 'all' ? String(day) : day + '.' + Math.floor(now / 3_600_000)
}
