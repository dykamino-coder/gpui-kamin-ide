import { expect, it } from 'vitest'
import { parseCodexRateLimits } from './codex-rate-limits'

it('retains both account windows when the legacy and keyed snapshots overlap', () => {
  const limits = parseCodexRateLimits({
    rateLimits: { limitId: 'codex', secondary: { usedPercent: 35, windowDurationMins: 10080 } },
    rateLimitsByLimitId: { codex: { primary: { usedPercent: 12, windowDurationMins: 300 } } },
  })
  expect(limits.buckets).toHaveLength(1)
  expect(limits.buckets[0]?.primary?.usedPercent).toBe(12)
  expect(limits.buckets[0]?.secondary?.usedPercent).toBe(35)
})
