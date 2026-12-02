// ChatGPT plan limits of the codex account (`account/rateLimits/read`) in the
// engine-neutral dashboard shape (shared/engine-rate-limits.ts).

import type { EngineLimitBucket, EngineLimitWindow, EngineRateLimits } from '../../shared/engine-rate-limits'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

function window(raw: unknown): EngineLimitWindow | null {
  const w = obj(raw)
  const used = num(w?.usedPercent)
  if (!w || used === null) return null
  // codex reports resetsAt in epoch seconds.
  const resets = num(w.resetsAt)
  return {
    usedPercent: Math.max(0, Math.min(100, used)),
    windowMinutes: num(w.windowDurationMins),
    resetsAt: resets === null ? null : resets * 1000,
  }
}

function bucket(raw: unknown): EngineLimitBucket | null {
  const s = obj(raw)
  if (!s) return null
  const b: EngineLimitBucket = {
    id: str(s.limitId),
    name: str(s.limitName),
    primary: window(s.primary),
    secondary: window(s.secondary),
    reached: str(s.rateLimitReachedType),
  }
  return b.primary || b.secondary || b.reached ? b : null
}

/** Normalizes an `account/rateLimits/read` response. */
export function parseCodexRateLimits(raw: unknown, now = Date.now()): EngineRateLimits {
  const res = obj(raw) ?? {}
  const main = obj(res.rateLimits)
  const buckets: EngineLimitBucket[] = []
  const first = bucket(main)
  const byId = obj(res.rateLimitsByLimitId)
  // Codex can copy a feature bucket into the legacy single-bucket field.
  // Prefer an explicitly keyed account over an unlabelled legacy snapshot.
  const mappedAccount = bucket(byId?.codex)
  if (first) {
    if (first.id === null && mappedAccount) {
      // A legacy feature duplicate has an exact window match; otherwise it
      // complements the keyed account (older app-servers omit limitId).
      const duplicate = Object.entries(byId ?? {}).find(([id, value]) => {
        const candidate = bucket(value)
        return (
          id !== 'codex' &&
          candidate &&
          ((first.primary && JSON.stringify(first.primary) === JSON.stringify(candidate.primary)) ||
            (first.secondary && JSON.stringify(first.secondary) === JSON.stringify(candidate.secondary)))
        )
      })
      first.id = duplicate?.[0] ?? 'codex'
    }
    buckets.push(first)
  }
  for (const [id, value] of Object.entries(byId ?? {})) {
    const b = bucket(value)
    if (!b) continue
    const existing = buckets.findIndex((entry) => entry.id === id)
    if (existing >= 0) {
      const previous = buckets[existing]!
      buckets[existing] = {
        ...previous,
        ...b,
        id: b.id ?? id,
        name: b.name ?? previous.name,
        reached: b.reached ?? previous.reached,
        primary: previous.primary ?? b.primary,
        secondary: previous.secondary ?? b.secondary,
      }
    } else buckets.push({ ...b, id: b.id ?? id })
  }
  const credits = obj(main?.credits)
  return {
    buckets,
    credits: credits
      ? {
          hasCredits: credits.hasCredits === true,
          unlimited: credits.unlimited === true,
          balance: str(credits.balance),
        }
      : null,
    planType: str(main?.planType),
    usageAllowed: typeof res.ordinaryUsageAllowed === 'boolean' ? res.ordinaryUsageAllowed : null,
    readAt: now,
  }
}
