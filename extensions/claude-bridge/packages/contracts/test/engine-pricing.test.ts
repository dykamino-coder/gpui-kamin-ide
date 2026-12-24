import { describe, expect, it } from 'vitest'
import { apiEquivalentCost, isAnthropicModel, pricesAsOf, pricingNote } from '../engine-pricing'
import { anthropicRate, costForUsage } from '../anthropic-pricing'
import { GEMINI_PRICES_AS_OF, geminiRateFor } from '../gemini-pricing'

const opus = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 }
const anthropic = () => opus
const million = { input: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 }

describe('engine pricing tables', () => {
  it('reads Gemini list prices through agy level suffixes and the google/ prefix', () => {
    expect(geminiRateFor('gemini-4-carbon-medium')).toEqual({ input: 4, cachedInput: 0.2, output: 20 })
    expect(geminiRateFor('google/Gemini-4-Neon-XHigh')).toEqual({ input: 3, cachedInput: 0.15, output: 15 })
    expect(geminiRateFor('gemini-4-hydrogen-low')).toEqual({ input: 1.5, cachedInput: 0.075, output: 7.5 })
    expect(geminiRateFor('gemini-4-argon')).toEqual({ input: 4, cachedInput: 0.2, output: 20 })
    // Not on the official page: no price, never a guess.
    expect(geminiRateFor('gemini-pro-orchestrator')).toBeNull()
    expect(geminiRateFor('gemini-pro-orchestrator-neon')).toBeNull()
  })

  it('prices the google table: Gemini at Gemini rates, Claude at the caller Anthropic rates', () => {
    const tokens = { input: 1_000_000, cacheRead: 2_000_000, cacheWrite: 0, output: 500_000 }
    expect(apiEquivalentCost('google', 'gemini-4-neon-high', tokens, false, anthropic)).toBeCloseTo(3 + 0.3 + 7.5, 9)
    expect(apiEquivalentCost('google', 'claude-opus-5-5-high', million, false, anthropic)).toBeCloseTo(4, 9)
    expect(apiEquivalentCost('google', 'gemini-pro-orchestrator', million, false, anthropic)).toBeNull()
    expect(apiEquivalentCost('google', null, million, false, anthropic)).toBeNull()
  })

  it('bills an Opus 5 fast turn at twice the standard rate', () => {
    const usage = { input_tokens: 1_000_000, output_tokens: 1_000_000 }
    expect(costForUsage(usage, anthropicRate('claude-opus-5'))).toBeCloseTo(30, 9)
    expect(costForUsage({ ...usage, speed: 'fast' }, anthropicRate('claude-opus-5'))).toBeCloseTo(60, 9)
  })

  it('keeps the other tables apart', () => {
    expect(apiEquivalentCost('openai', 'gpt-5.6-sol', million, false, anthropic)).toBeCloseTo(5, 9)
    expect(apiEquivalentCost('openai', 'gpt-5.5', million, false, anthropic)).toBeCloseTo(5, 9)
    expect(apiEquivalentCost('openai', 'gemini-4-carbon', million, false, anthropic)).toBeNull()
    expect(apiEquivalentCost('unpriced', 'gemini-4-carbon', million, false, anthropic)).toBeNull()
    expect(apiEquivalentCost('anthropic', 'claude-opus-5-5', million, false, anthropic)).toBeCloseTo(4, 9)
    expect(isAnthropicModel('anthropic/claude-sonnet-5-5-low')).toBe(true)
    expect(isAnthropicModel('gemini-4-carbon')).toBe(false)
  })

  it('dates and explains each table', () => {
    expect(pricesAsOf('google')).toBe(GEMINI_PRICES_AS_OF)
    expect(pricesAsOf('anthropic')).toBeNull()
    expect(pricingNote('google')).toContain('Claude models at Anthropic API prices')
  })
})
