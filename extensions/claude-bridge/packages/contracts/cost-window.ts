/** Calendar days in the viewer's IANA zone, including today. The lower-bound
 * search also handles zones whose midnight is skipped by a clock change. */
export function costWindow(days: number, now: number, timezone = 'UTC'): { since: Date; until: Date } {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const dateKey = (time: number) => {
    const parts = format.formatToParts(time)
    const part = (type: string) => parts.find((p) => p.type === type)!.value
    return `${part('year')}-${part('month')}-${part('day')}`
  }
  const today = Date.parse(`${dateKey(now)}T00:00:00Z`)
  const midnight = (date: number) => {
    const target = new Date(date).toISOString().slice(0, 10)
    let lo = date - 36 * 3_600_000
    let hi = date + 36 * 3_600_000
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (dateKey(mid) < target) lo = mid + 1
      else hi = mid
    }
    return new Date(lo)
  }
  return { since: midnight(today - (days - 1) * 86_400_000), until: midnight(today + 86_400_000) }
}

export function costTimezone(value: string | undefined): string {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value ?? 'UTC' }).resolvedOptions().timeZone
  } catch {
    return 'UTC'
  }
}
