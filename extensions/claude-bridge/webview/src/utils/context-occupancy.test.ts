import { describe, expect, it } from 'vitest'

import { parseSessionStatus } from '../../../server/src/core/pty/session-statusline-snapshot'
import { computeContextStats } from './session-cost'

describe('one context snapshot on the server and in the header', () => {
  for (const engine of ['claude', 'codex', 'antigravity']) {
    for (const threshold of [null, 469_200]) {
      for (const tokens of [23_460, 0, null]) {
        it(`${engine}: tokens=${tokens}, compact=${threshold}`, () => {
          const snapshot = parseSessionStatus({
            observedAt: '2026-12-04T00:00:02Z',
            context: { tokens, size: 1_000_000, used_percentage: 77 },
          })!
          const session = { ...snapshot, engine, autoCompactAt: threshold }
          const journal = [{ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 90_000 } } }]
          // Also exercise a fresh snapshot after a compact boundary.
          for (const entries of [journal, [...journal, { type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-04T00:00:01Z' }]]) {
            const header = computeContextStats(entries, true, null, session)!
            const expected = tokens === null ? null : Math.round(tokens / 1_000_000 * 100)
            expect(snapshot.contextPercent).toBe(expected)
            expect(header).toMatchObject({
              pct: snapshot.contextPercent, used: tokens, limit: 1_000_000,
              autoCompactPercent: threshold === null ? null : 47,
            })
            // One reading for every engine: no engine's count is shown as a guess.
            expect(header).not.toHaveProperty('estimated')
          }
        })
      }
    }
  }
})
