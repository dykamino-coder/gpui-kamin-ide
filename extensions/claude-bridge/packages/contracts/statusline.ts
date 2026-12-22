// The Claude status line's plan windows (BR-20): one parser for the dashboard
// plan-usage view and for the chat's session:usage snapshot.
import type { UsageWindow } from './plan-usage.js'

/** The windows every account has: five hours and the week. */
export const STATUSLINE_WINDOW_IDS = ['five_hour', 'seven_day']

export function isUsagePercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}
function version(value: unknown): string | null {
  return typeof value === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]{1,32})?$/.test(value) ? value : null
}
export function parseStatusline(raw: unknown): { windows: UsageWindow[]; version: string | null } {
  if (!raw || typeof raw !== 'object') return { windows: [], version: null }
  const data = raw as Record<string, unknown>
  const observedAt =
    typeof data.observedAt === 'string' && Number.isFinite(Date.parse(data.observedAt))
      ? data.observedAt
      : new Date().toISOString()
  const limits =
    data.rate_limits && typeof data.rate_limits === 'object' ? (data.rate_limits as Record<string, unknown>) : {}
  const windows: UsageWindow[] = []
  for (const id of STATUSLINE_WINDOW_IDS) {
    const rawWindow = limits[id]
    if (!rawWindow || typeof rawWindow !== 'object') continue
    const value = rawWindow as Record<string, unknown>
    if (
      !isUsagePercent(value.used_percentage) ||
      typeof value.resets_at !== 'number' ||
      !Number.isSafeInteger(value.resets_at) ||
      value.resets_at <= 0 ||
      value.resets_at > 253402300799
    )
      continue
    if (value.resets_at * 1000 <= Date.now()) continue
    windows.push({
      id,
      label: id === 'five_hour' ? '5 hours' : 'Week (all)',
      percent: value.used_percentage,
      resetsAt: new Date(value.resets_at * 1000).toISOString(),
      resetText: null,
      observedAt,
      source: 'statusline',
      freshness: 'fresh',
      reason: null,
    })
  }
  return { windows, version: version(data.version) }
}
