import type { EngineAccountSnapshot } from '../../shared/engine-account-snapshot'
import type { EngineRateLimits } from '../../shared/engine-rate-limits'
import { limitWindowLabel } from '../../shared/engine-rate-limits'
import type { PlanUsageData } from '../../shared/plan-usage'
import type { AgyBucket } from '../pty/antigravity-usage'

export function emptyAccountSnapshot(error?: string): EngineAccountSnapshot {
  return { email: null, plan: null, windows: [], observedAt: null, errors: error ? [error] : [] }
}

export function claudeSnapshot(account: Record<string, unknown>, usage: PlanUsageData | null): EngineAccountSnapshot {
  const snapshot = emptyAccountSnapshot(typeof account.error === 'string' ? account.error : undefined)
  snapshot.email = typeof account.email === 'string' ? account.email : null
  snapshot.plan = typeof account.plan === 'string' ? account.plan : null
  if (typeof account.expiresAt === 'string') snapshot.tokenExpiresAt = account.expiresAt
  if (typeof account.expiresAt === 'number') snapshot.tokenExpiresAt = new Date(account.expiresAt).toISOString()
  if (typeof account.loginExpiresAt === 'string') snapshot.signInExpiresAt = account.loginExpiresAt
  if (!usage) return snapshot
  snapshot.observedAt = usage.observedAt
  snapshot.windows = usage.windows.map((w) => ({
    id: w.id,
    label: w.id === 'five_hour' ? '5-hour limit' : w.label,
    scope: w.model || 'All models',
    usedPercent: w.percent,
    resetsAt: w.resetsAt,
    resetText: w.resetText,
    stale: w.freshness === 'stale',
  }))
  if (usage.reason) snapshot.errors.push(`Usage: ${usage.reason}`)
  for (const id of ['five_hour', 'seven_day']) {
    if (!usage.windows.some((w) => w.id === id) && !(id === 'five_hour' && usage.reason?.includes('5-hour')))
      snapshot.errors.push(`CLI did not report the ${id === 'five_hour' ? '5-hour' : 'weekly all-models'} window`)
  }
  return snapshot
}

export function codexSnapshot(
  account: { email?: string | null; planType?: string | null },
  limits: EngineRateLimits | null,
  error?: string,
): EngineAccountSnapshot {
  const snapshot = emptyAccountSnapshot(error)
  snapshot.email = account.email ?? null
  snapshot.plan = limits?.planType ?? account.planType ?? null
  snapshot.observedAt = limits ? new Date(limits.readAt).toISOString() : null
  snapshot.windows =
    limits?.buckets.flatMap((bucket, b) =>
      [bucket.primary, bucket.secondary].flatMap((window, i) =>
        window
          ? [
              {
                id: `${bucket.id ?? b}:${i}`,
                label: limitWindowLabel(window.windowMinutes, i ? 'Secondary limit' : 'Primary limit'),
                scope: bucket.name || 'All models',
                usedPercent: window.usedPercent,
                resetsAt: window.resetsAt === null ? null : new Date(window.resetsAt).toISOString(),
              },
            ]
          : [],
      ),
    ) ?? []
  if (
    limits?.buckets.length &&
    !limits.buckets.some((bucket) => [bucket.primary, bucket.secondary].some((window) => window?.windowMinutes === 300))
  ) {
    snapshot.errors.push('App-server did not report a 5-hour window')
  }
  return snapshot
}

export function antigravitySnapshot(
  usage: { at: string; buckets: AgyBucket[] } | undefined,
  error?: string,
): EngineAccountSnapshot {
  const snapshot = emptyAccountSnapshot(error)
  snapshot.observedAt = usage?.at ?? null
  snapshot.windows =
    usage?.buckets.map((b) => ({
      id: b.id,
      label: b.window === '5h' ? '5-hour limit' : b.window === 'weekly' ? 'Weekly limit' : b.label,
      scope: b.group || 'All models',
      usedPercent: Math.round((1 - b.remaining) * 1000) / 10,
      resetsAt: b.resetsAt,
      stale: !!error,
    })) ?? []
  return snapshot
}
