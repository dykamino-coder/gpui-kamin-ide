import 'reflect-metadata'
import { describe, expect, it } from 'vitest'
import { tierForModel } from './users'
import { tableCost, type SpendRow } from './engine-spend'

describe('dashboard model prices', () => {
  const row: SpendRow = {
    model: 'claude-haiku-5-5',
    engine: 'claude',
    input_tokens: 80_000,
    output_tokens: 1_000,
    cache_read_tokens: 10_000,
    cache_write_tokens: 20_000,
    cache_write_1h_tokens: 5_000,
  }

  it('uses the stored long-prompt flag, including the one-hour cache surcharge', () => {
    const standard = (80_000 * 0.1 + 1_000 * 0.5 + 10_000 * 0.01 + 20_000 * 0.125 + 5_000 * 0.075) / 1_000_000
    expect(tableCost('anthropic', row)).toBeCloseTo(standard, 12)
    expect(tableCost('anthropic', { ...row, long_prompt: true })).toBeCloseTo(standard * 5, 12)
  })

  it.each(['claude-fable-5-2', 'claude-opus-5-5'])('keeps standard rollup prices for fast-capable %s', (model) => {
    const base = tierForModel(model)
    expect(Object.keys(base).sort()).toEqual(['cacheRead', 'cacheWrite', 'input', 'output'])
    expect(
      tableCost('anthropic', {
        ...row,
        model,
        input_tokens: 1_000_000,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cache_write_1h_tokens: 0,
      }),
    ).toBe(base.input)
  })

  it('prices Fable 5.2 and keeps Fable 5.1 pricing for old session models', () => {
    expect(tierForModel('claude-fable-5-2')).toEqual({ input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2, fast: 2 }) // one table with the chat bar; rows carry no speed
    expect(tierForModel('claude-fable-5-1')).toEqual({ input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 })
    expect(tierForModel('claude-opus-5')).toEqual({ input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 })
  })

  it('prices current Sonnet models without changing historical Sonnet rates', () => {
    expect(tierForModel('claude-sonnet-5-5')).toEqual({ input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 })
    expect(tierForModel('claude-sonnet-5')).toEqual({ input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 })
    expect(tierForModel('claude-sonnet-4-6')).toEqual({ input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 })
  })
})
