// Counts a Bridge page reports, made safe for the incident log.
import type { ScrollCounters } from '@kamin/bridge-contracts/renderer-sample'

export const MAX_COUNTER = 1_000_000_000

export function boundedCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0
  return Math.min(MAX_COUNTER, Math.max(0, Math.trunc(value)))
}

export function safeScroll(raw: unknown): { scroll?: ScrollCounters } {
  if (!raw || typeof raw !== "object") return {}
  const r = raw as Record<string, unknown>
  return { scroll: {
    steps: boundedCount(r.steps),
    easedSteps: boundedCount(r.easedSteps),
    writes: boundedCount(r.writes),
    upJumps: boundedCount(r.upJumps),
    maxLagMs: boundedCount(r.maxLagMs),
  } }
}