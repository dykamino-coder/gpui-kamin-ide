import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationCostTotals, CostEntry } from '@kamin/bridge-contracts/conversation-cost'
import { COST_CHECK_MS, ConversationCostPublisher } from './conversation-cost-publisher'

// One Claude turn per record; record n ends at byte 100 * (n + 1).
const turn = (n: number): CostEntry => ({
  type: 'assistant',
  uuid: `u${n}`,
  message: { id: `m${n}`, model: 'claude-haiku-4-5', usage: { input_tokens: 1000, output_tokens: 100 } },
})

function harness() {
  const sent: ConversationCostTotals[] = []
  const journal = { size: 0 }
  const publisher = new ConversationCostPublisher(
    (cost) => sent.push(cost),
    () => journal.size,
    () => 'anthropic',
  )
  const read = (from: number, to: number) => {
    for (let n = from; n < to; n++) publisher.accept(turn(n), 100 * (n + 1), '/j.jsonl')
  }
  return { sent, journal, publisher, read }
}

describe('ConversationCostPublisher', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('publishes the whole journal once the fold has read it', () => {
    const { sent, journal, read } = harness()
    journal.size = 1000
    read(0, 10)
    vi.advanceTimersByTime(COST_CHECK_MS)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.cost).toBeGreaterThan(0)
  })

  // The owner's figure fell to the sum of the last history page and climbed
  // back on every engine switch. A fold restarted from byte 0 (a new session
  // of the conversation, a full replay) must not publish its partial sums.
  it('never publishes a smaller figure while a restarted fold catches up', () => {
    const { sent, journal, publisher, read } = harness()
    journal.size = 1000
    read(0, 10)
    vi.advanceTimersByTime(COST_CHECK_MS)
    const full = sent.at(-1)!.cost
    publisher.reset()
    for (let n = 0; n < 10; n++) {
      read(n, n + 1)
      vi.advanceTimersByTime(COST_CHECK_MS)
    }
    expect(sent.every((s) => s.cost >= full - 1e-12)).toBe(true)
    journal.size = 1100
    read(10, 11)
    vi.advanceTimersByTime(COST_CHECK_MS)
    vi.advanceTimersByTime(COST_CHECK_MS)
    const costs = sent.map((s) => s.cost)
    expect(costs).toEqual([...costs].sort((a, b) => a - b))
    expect(costs.at(-1)).toBeGreaterThan(full)
  })

  it('publishes a fold that has read every complete record of a journal with an unfinished last line', () => {
    const { sent, journal, read } = harness()
    journal.size = 1040
    read(0, 10)
    vi.advanceTimersByTime(COST_CHECK_MS * 4)
    expect(sent).toHaveLength(1)
  })

  it('gives the last figure to a new socket and does not repeat an unchanged one', () => {
    const { sent, journal, publisher, read } = harness()
    journal.size = 200
    read(0, 2)
    vi.advanceTimersByTime(COST_CHECK_MS)
    publisher.reset()
    read(0, 2)
    vi.advanceTimersByTime(COST_CHECK_MS)
    expect(sent).toHaveLength(1)
    publisher.resend()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
  })
})
