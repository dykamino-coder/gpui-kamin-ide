import { describe, expect, it } from 'vitest'
import { tableCost } from '../core/dashboard/controllers/engine-spend'
import { anthropicCost, anthropicRate } from './anthropic-pricing'

describe('the shared Anthropic money formula', () => {
  it('prices long prompts, 1-hour cache writes and fast turns by the model rate', () => {
    const tokens = {
      input: 1_000_000,
      output: 1_000_000,
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
      cacheWrite1h: 400_000,
    }
    const haiku = anthropicRate('claude-haiku-5-5')
    // 0.1 + 0.5 + 0.01 + 0.125 + 0.4 × (0.2 − 0.125)
    expect(anthropicCost(haiku, tokens)).toBeCloseTo(0.765, 9)
    expect(anthropicCost(haiku, tokens, { longPrompt: true })).toBeCloseTo(0.765 * 5, 9)
    const opus = anthropicRate('claude-opus-5-5')
    expect(anthropicCost(opus, tokens, { fast: true })).toBeCloseTo(2 * anthropicCost(opus, tokens), 9)
    // A model without a fast rate and an unknown model (Sonnet's rate).
    expect(anthropicCost(anthropicRate('claude-sonnet-5'), tokens, { fast: true })).toBeCloseTo(
      anthropicCost(anthropicRate('claude-sonnet-5'), tokens),
      9,
    )
    expect(anthropicRate('mystery')).toEqual(anthropicRate('claude-sonnet-4-6'))
    // 1-hour writes never exceed all writes.
    expect(anthropicCost(haiku, { ...tokens, cacheWrite1h: 9_000_000 })).toBeCloseTo(
      anthropicCost(haiku, { ...tokens, cacheWrite1h: 1_000_000 }),
      9,
    )
  })

  it('is the dashboard row price: aggregated rows carry a long-prompt flag and no speed', () => {
    const row = {
      model: 'claude-haiku-5-5',
      engine: 'claude',
      long_prompt: true,
      input_tokens: 10n,
      output_tokens: 20,
      cache_read_tokens: 30,
      cache_write_tokens: 40,
      cache_write_1h_tokens: 5,
    }
    expect(tableCost('anthropic', row)).toBeCloseTo(
      anthropicCost(
        anthropicRate(row.model),
        { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, cacheWrite1h: 5 },
        { longPrompt: true },
      ),
      12,
    )
  })
})
