import { describe, expect, it } from 'vitest'
import { computeContextStats } from './session-cost'

describe('context observation selection', () => {
  for (const tokens of [100_000, null]) {
    it(`ignores a delayed ${tokens} token snapshot after a newer response`, () => {
      const header = computeContextStats([{
        type: 'assistant', timestamp: '2026-12-04T00:00:02Z',
        message: { model: 'claude-opus-5-5', usage: { input_tokens: 200_000 } },
      }], true, null, {
        engine: 'claude', contextTokens: tokens, contextWindowSize: 1_000_000,
        autoCompactAt: 469_200, observedAt: '2026-12-04T00:00:01Z',
      })!
      expect(header).toMatchObject({ used: 200_000, pct: 20, freshness: 'usage' })
    })
  }

  it('keeps the estimated provenance of an archived maximum after a smaller exact response', () => {
    const entries = [
      { type: 'system', subtype: 'api_usage', engine: 'antigravity', model: 'gemini-4', contextWindow: 1_000_000, usage: { input_tokens: 22_000 } },
      { type: 'system', subtype: 'engine_context', engine: 'antigravity', contextTokens: 30_000 },
      { type: 'system', subtype: 'api_usage', engine: 'antigravity', model: 'gemini-4', contextWindow: 1_000_000, usage: { input_tokens: 23_000 } },
    ]
    expect(computeContextStats(entries, false, null)).toMatchObject({ used: 30_000, pct: 3, estimated: true })
    expect(computeContextStats(entries, true, null)).toMatchObject({ used: 23_000, estimated: false })
  })
})
