import { describe, expect, it } from 'vitest'

import {
  AUTO_COMPACT_TARGET_TOKENS,
  autoCompactEnv,
  autoCompactThreshold,
  codexAutoCompactThreshold,
} from '../auto-compact'

/** What Claude Code 2.1.336 computes from the env Bridge sets (read from the
 *  CLI on the stand): the window by its token parser ("600k"), clamped to the
 *  model's window, less min(maxOutputTokens, 20k); then
 *  min(floor(w * pct / 100), w - 13k), the percentage by parseFloat in (0, 100]. */
function cliThreshold(env: Record<string, string>, modelWindow: number, maxOutputTokens = 64_000): number {
  const raw = env.CLAUDE_CODE_AUTO_COMPACT_WINDOW!.trim()
  const unit = raw.slice(-1).toLowerCase()
  const configured = unit === 'k' ? parseFloat(raw) * 1000 : unit === 'm' ? parseFloat(raw) * 1e6 : Number(raw)
  const window = Math.min(modelWindow, Math.max(100_000, Math.round(configured)))
  const remainder = window - Math.min(maxOutputTokens, 20_000)
  const pct = parseFloat(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ?? '')
  const ceiling = remainder - 13_000
  return pct > 0 && pct <= 100 ? Math.min(Math.floor(remainder * (pct / 100)), ceiling) : ceiling
}

describe('auto-compact policy', () => {
  it('compacts a Claude chat at exactly 500,000 tokens of a 600,000-token window', () => {
    expect(autoCompactEnv().CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('600k')
    for (const model of [600_000, 1_000_000, 2_000_000]) expect(cliThreshold(autoCompactEnv(), model)).toBe(500_000)
    expect(AUTO_COMPACT_TARGET_TOKENS).toBe(500_000)
  })

  it('the meter shows the count the CLI uses, for every model window', () => {
    for (const model of [1_000_000, 600_000, 580_000, 400_000, 272_000, 200_000, 150_000, 128_000])
      expect(autoCompactThreshold(model)).toBe(cliThreshold(autoCompactEnv(), model))
    // Unknown window: the override is not clamped.
    for (const unknown of [null, undefined, 0]) expect(autoCompactThreshold(unknown)).toBe(500_000)
    // A smaller model keeps working: the window is clamped first.
    expect(autoCompactThreshold(200_000)).toBe(155_172)
  })

  it('Codex compacts at the same 500,000, capped at 90 % of a smaller window', () => {
    expect(codexAutoCompactThreshold(1_000_000)).toBe(500_000)
    expect(codexAutoCompactThreshold(272_000)).toBe(244_800)
    expect(codexAutoCompactThreshold(null)).toBe(500_000)
  })
})
