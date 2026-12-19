// The ChatGPT chat's `session:usage` snapshot: plan windows, codex's own
// context count and the point where codex compacts the chat.

import { codexAutoCompactThreshold } from '@kamin/bridge-contracts/auto-compact'
import { codexLimitView, type EngineRateLimits } from '../../shared/engine-rate-limits'
import type { EngineContextFact } from '@kamin/bridge-contracts/engine-accounting'
import type { SessionUsage, SessionUsageWindow } from './session-statusline'
import { engineContextUsage } from '@kamin/bridge-contracts/session-usage'

/** ChatGPT plan windows (`account/rateLimits/read`, account-wide bucket) as a
 *  `session:usage` snapshot tagged `engine: 'codex'`. 5-hour and weekly
 *  windows take the ids the Claude status line uses, so the row labels them
 *  alike. The context fields are codex's own count from its last token report
 *  (codexContextFact), as every engine's snapshot carries it; none yet: unknown. */
export function codexPlanUsage(
  limits: EngineRateLimits | null,
  model: string | null,
  effort: string | null,
  context: { fact: EngineContextFact; at: string } | null = null,
  autoCompactAt: number = codexAutoCompactThreshold(null),
): SessionUsage {
  const account = limits
    ? (limits.buckets.find((b) => b.id === 'codex') ??
      (limits.buckets.length === 1 && limits.buckets[0]?.id === null ? limits.buckets[0] : undefined))
    : undefined
  const view = limits ? codexLimitView({ ...limits, buckets: account ? [account] : [] }) : null
  const windows: SessionUsageWindow[] = view
    ? view.windows.map((window) => ({
        id: window.chatId,
        label: window.label,
        scope: window.scope,
        percent: window.usedPercent,
        resetsAt: window.resetsAt,
      }))
    : []
  const limitsAt = limits ? new Date(limits.readAt).toISOString() : null
  const observed = [limitsAt, context?.at].filter((at): at is string => !!at).sort()
  return {
    windows,
    ...engineContextUsage(context?.fact ?? null),
    autoCompactAt,
    model,
    effort,
    // The newest of what it reports: a context count after the limits read.
    observedAt: observed.at(-1) ?? new Date().toISOString(),
    limitsObservedAt: limitsAt,
    ...(view ? { plan: view.plan } : {}),
    engine: 'codex',
  }
}
