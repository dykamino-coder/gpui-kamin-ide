import { describe, expect, it } from 'vitest'
import { computeContextStats, foldCost } from './session-cost'

// A Claude turn on the haiku tier.
const turn = (n: number) => ({
  type: 'assistant',
  uuid: `u${n}`,
  message: { id: `m${n}`, model: 'claude-haiku-4-5', usage: { input_tokens: 1000 + n, output_tokens: 100 } },
})
const history = Array.from({ length: 1000 }, (_, n) => turn(n))

describe('the chat cost figure', () => {
  // The owner's Claude figure "danced" between 92 and 102 dollars: after each
  // engine switch the page held only the last history page and summed it,
  // then summed more as older pages arrived. The server's total over the whole
  // journal is the figure, whatever part of the history the page holds.
  it('shows the conversation total the server folded, not the sum of the loaded pages', () => {
    const whole = foldCost(history)
    for (const loaded of [history.slice(-200), history.slice(-400), history]) {
      const stats = computeContextStats(loaded, true, 'claude-haiku-4-5', null, undefined, loaded, whole)!
      expect(stats.cost).toBe(whole.cost)
    }
  })

  it('shows the total while the page holds no history at all (a replay just began)', () => {
    const whole = foldCost(history)
    expect(computeContextStats([], true, 'claude-haiku-4-5', null, undefined, [], whole)?.cost).toBe(whole.cost)
  })

  it('still sums the loaded records for a server that publishes no total', () => {
    const tail = history.slice(-200)
    expect(computeContextStats(tail, true, 'claude-haiku-4-5', null, undefined, tail)!.cost).toBeCloseTo(foldCost(tail).cost, 12)
  })
})
