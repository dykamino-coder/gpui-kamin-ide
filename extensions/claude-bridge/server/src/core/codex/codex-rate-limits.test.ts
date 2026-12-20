import { expect, it } from 'vitest'
import { parseCodexRateLimits } from './codex-rate-limits'

it.each(['primary', 'secondary'] as const)('never assigns anonymous limits by a matching %s window', (matched) => {
  const same = { usedPercent: 0, windowDurationMins: 300, resetsAt: 1900000000 }
  const legacy = { primary: { usedPercent: 5 }, secondary: { usedPercent: 20 }, [matched]: same }
  const review = { primary: { usedPercent: 70 }, secondary: { usedPercent: 80 }, [matched]: same }
  const parsed = parseCodexRateLimits({ rateLimits: legacy, rateLimitsByLimitId: { codex: legacy, review } })
  expect(parsed.buckets.find((entry) => entry.id === 'review')).toMatchObject({
    primary: { usedPercent: review.primary.usedPercent },
    secondary: { usedPercent: review.secondary.usedPercent },
  })
  expect(parsed.buckets.find((entry) => entry.id === null)).toBeUndefined()
})

it('retains both account windows when the legacy and keyed snapshots overlap', () => {
  const limits = parseCodexRateLimits({
    rateLimits: { limitId: 'codex', secondary: { usedPercent: 35, windowDurationMins: 10080 } },
    rateLimitsByLimitId: { codex: { primary: { usedPercent: 12, windowDurationMins: 300 } } },
  })
  expect(limits.buckets).toHaveLength(1)
  expect(limits.buckets[0]?.primary?.usedPercent).toBe(12)
  expect(limits.buckets[0]?.secondary?.usedPercent).toBe(35)
})
