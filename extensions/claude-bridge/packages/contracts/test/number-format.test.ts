import { expect, it } from 'vitest'
import { compactNumber, hourLabel, plural, shortModel } from '../number-format'

it('writes numbers short, also at the edge of a unit', () => {
  expect([0, 950, 1_000, 1_250, 12_000, 999_960, 3_400_000].map(compactNumber)).toEqual(['0', '950', '1K', '1.3K', '12K', '1M', '3.4M'])
  expect([9, null].map(hourLabel)).toEqual(['09:00', '—'])
})

it('puts a word after its count', () => {
  expect([0, 1, 2].map((n) => plural(n, 'tool call'))).toEqual(['0 tool calls', '1 tool call', '2 tool calls'])
})

it('names a model of Claude by its family and version, without the date', () => {
  expect(['claude-opus-5-6', 'claude-opus-4-8-20250101', 'claude-sonnet-4-20250514', 'gpt-6.3', null].map(shortModel))
    .toEqual(['Opus 5.6', 'Opus 4.8', 'Sonnet 4', 'gpt-6.3', '—'])
})