import type { EngineAccountSnapshot } from '@kamin/bridge-contracts/engine-account-snapshot'
import type { EngineRateLimits } from '../../shared/engine-rate-limits'
import { codexLimitView } from '../../shared/engine-rate-limits'
import type { PlanUsageData } from '@kamin/bridge-contracts/plan-usage'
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
    label: w.id === 'five_hour' ? '5-hour limit' : 'Weekly limit',
    scope: w.model || 'All models',
    usedPercent: w.percent,
    resetsAt: w.resetsAt,
    resetText: w.resetText,
    stale: w.freshness === 'stale',
  }))
  const metadataReasons = ['missing-common-window', 'reset-timestamp-unavailable', 'not-reported']
  const missingFiveHour = usage.reason?.startsWith('5-hour limit is not reported by Claude Code')
  if (usage.reason && !metadataReasons.includes(usage.reason) && !missingFiveHour)
    snapshot.errors.push(`Usage: ${usage.reason}`)
  for (const id of ['five_hour', 'seven_day']) {
    if (!usage.windows.some((w) => w.id === id))
      (snapshot.notReported ??= []).push({
        id,
        label: id === 'five_hour' ? '5-hour limit' : 'Weekly limit',
        cli: 'Claude Code',
        detail: id === 'five_hour' && missingFiveHour ? usage.reason! : `CLI did not report ${id}`,
      })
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
  const view = limits ? codexLimitView(limits) : null
  snapshot.plan = account.planType ?? view?.plan ?? null
  snapshot.observedAt = limits ? new Date(limits.readAt).toISOString() : null
  snapshot.usageAllowed = limits?.usageAllowed ?? null
  snapshot.credits = limits?.credits ?? null
  snapshot.reached =
    limits?.buckets.flatMap((bucket) =>
      bucket.reached
        ? [
            {
              scope: bucket.name || (bucket.id === 'codex' ? 'All models' : bucket.id || 'Scope not specified'),
              reason: bucket.reached,
            },
          ]
        : [],
    ) ?? []
  snapshot.windows = view ? view.windows.map(({ chatId: _chatId, ...window }) => window) : []
  if (
    limits?.buckets.length &&
    !limits.buckets.some((bucket) => [bucket.primary, bucket.secondary].some((window) => window?.windowMinutes === 300))
  ) {
    snapshot.notReported = [
      {
        id: 'five_hour',
        label: '5-hour limit',
        cli: 'ChatGPT CLI',
        detail: 'App-server did not report a 5-hour window',
      },
    ]
  }
  return snapshot
}

export function antigravitySnapshot(
  usage: { at: string; buckets: AgyBucket[] } | undefined,
  error?: string,
): EngineAccountSnapshot {
  const snapshot = emptyAccountSnapshot(error)
  snapshot.observedAt = usage?.at ?? null
  // agy's quota is per model group; a bucket without its group is not one of
  // all models, so it says the scope is not given rather than guess one.
  const scope = (b: AgyBucket) => b.group.replace(/\bmodels\b/i, 'models') || 'Scope not specified'
  snapshot.windows =
    usage?.buckets.map((b) => ({
      id: b.id,
      label: b.window === '5h' ? '5-hour limit' : b.window === 'weekly' ? 'Weekly limit' : b.label,
      scope: scope(b),
      usedPercent: Math.round((1 - b.remaining) * 1000) / 10,
      resetsAt: b.resetsAt,
      stale: !!error,
    })) ?? []
  // As for Claude and ChatGPT: a window a read left out is named as not
  // reported, for each group agy reported, not taken as unlimited.
  const groups = new Map<string, AgyBucket[]>()
  for (const b of usage?.buckets ?? []) groups.set(scope(b), [...(groups.get(scope(b)) ?? []), b])
  for (const [group, buckets] of groups)
    for (const [window, label] of [
      ['5h', '5-hour limit'],
      ['weekly', 'Weekly limit'],
    ] as const)
      if (!buckets.some((b) => b.window === window))
        (snapshot.notReported ??= []).push({
          id: `${group}:${window}`,
          label,
          cli: 'Antigravity CLI',
          detail: `${group}: CLI did not report a ${window === '5h' ? '5-hour' : 'weekly'} window`,
        })
  return snapshot
}
