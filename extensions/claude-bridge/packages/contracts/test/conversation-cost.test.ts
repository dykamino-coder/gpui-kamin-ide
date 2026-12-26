import { describe, expect, it } from 'vitest'
import { ConversationCost, type CostEntry } from '../conversation-cost'
import type { PricingTable } from '../engine-pricing'

const pricing = (engine: string): PricingTable => (engine === 'codex' ? 'openai' : engine === 'claude' ? 'anthropic' : 'unpriced')

const claude = (id: string, uuid: string, output: number): CostEntry => ({
  type: 'assistant',
  uuid,
  message: { id, model: 'claude-haiku-4-5', usage: { input_tokens: 1000, output_tokens: output } },
})
const codex = (uuid: string, input: number, engine = 'codex'): CostEntry => ({
  type: 'system',
  subtype: 'api_usage',
  engine,
  uuid,
  model: 'gpt-5.5',
  usage: { input_tokens: input, output_tokens: 100 },
})
const report = (uuid: string, costUsd: number, engine = 'codex'): CostEntry => ({
  type: 'system',
  subtype: 'engine_cost',
  engine,
  uuid,
  costMode: 'cumulative',
  costUsd,
})

const fold = (entries: CostEntry[]) => {
  const cost = new ConversationCost(pricing)
  for (const entry of entries) cost.accept(entry)
  return cost.totals()
}

describe('ConversationCost', () => {
  it('counts a model turn split over several lines once, at its largest usage', () => {
    const one = fold([claude('m1', 'a', 50)])
    const split = fold([claude('m1', 'a', 10), claude('m1', 'b', 50), claude('m1', 'c', 50)])
    expect(split.cost).toBeCloseTo(one.cost)
    expect(fold([claude('m1', 'a', 50), claude('m2', 'b', 50)]).cost).toBeCloseTo(2 * one.cost)
  })

  it('prices a request read twice once', () => {
    expect(fold([codex('u1', 1000), codex('u1', 1000)]).engineCosts[0]!.usd).toBeCloseTo(fold([codex('u1', 1000)]).engineCosts[0]!.usd)
  })

  it("replaces the table's estimate of exactly the requests an engine report covers", () => {
    const totals = fold([codex('u1', 1000), codex('u2', 1000), report('r1', 0.5), codex('u3', 1000)])
    const one = fold([codex('u3', 1000)]).engineCosts[0]!.usd
    expect(totals.engineCosts).toHaveLength(1)
    expect(totals.engineCosts[0]).toMatchObject({ engine: 'codex', reported: true, tablePriced: true })
    expect(totals.engineCosts[0]!.usd).toBeCloseTo(0.5 + one)
  })

  describe('usage without a model', () => {
    const { model: _model, ...bare } = codex('s1', 1000)
    const unnamed: CostEntry = { ...bare, usageKind: 'service' }
    const twice = 2 * fold([codex('u1', 1000)]).engineCosts[0]!.usd

    it.each([
      ['before', [codex('u1', 1000), unnamed]],
      ['after', [unnamed, codex('u1', 1000)]],
    ])('is priced as the answer %s it, marked an estimate', (_name, entries) => {
      const [share] = fold(entries).engineCosts
      expect(share).toMatchObject({ engine: 'codex', unpricedTokens: 0, modelEstimated: true })
      expect(share!.usd).toBeCloseTo(twice, 12)
    })

    it('stays tokens while no answer named a model, and leaves with an engine report', () => {
      expect(fold([unnamed]).engineCosts).toEqual([{ engine: 'codex', usd: 0, unpricedTokens: 1100 }])
      const [share] = fold([unnamed, report('r1', 0.5), codex('u1', 1000)]).engineCosts
      expect(share).toMatchObject({ unpricedTokens: 0 })
      expect(share!.modelEstimated).toBeUndefined()
      expect(share!.usd).toBeCloseTo(0.5 + twice / 2, 12)
    })

    it('survives a checkpoint', () => {
      const cost = new ConversationCost(pricing)
      cost.accept(unnamed)
      const resumed = ConversationCost.resume(pricing, JSON.parse(JSON.stringify(cost.checkpoint())))
      resumed.accept(codex('u1', 1000))
      expect(resumed.totals()).toEqual(fold([unnamed, codex('u1', 1000)]))
    })

    it('marks Claude’s share too', () => {
      const line = claude('m2', 'b', 50)
      const totals = fold([claude('m1', 'a', 50), { ...line, message: { ...line.message, model: undefined } }])
      expect(totals.modelEstimated).toBe(true)
      expect(totals.cost).toBeCloseTo(2 * fold([claude('m1', 'a', 50)]).cost, 12)
    })
  })

  it('keeps the tokens of a model without a price as tokens', () => {
    expect(fold([codex('u1', 1000, 'mystery')]).engineCosts).toEqual([{ engine: 'mystery', usd: 0, unpricedTokens: 1100 }])
  })

  // Property: a conversation only grows, so every figure the fold shows after
  // each new record is at least the one before (engines that bill by table).
  it('never shows a smaller total while the conversation only grows', () => {
    let seed = 7
    const random = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31)
    for (let run = 0; run < 200; run++) {
      const cost = new ConversationCost(pricing)
      let before = { claude: 0, codex: 0 }
      let message = 0
      for (let n = 0; n < 60; n++) {
        const r = random()
        // Split lines of one turn repeat its message id with a smaller or equal usage.
        if (r < 0.3) cost.accept(claude(`m${message}`, `c${run}-${n}`, Math.floor(random() * 400)))
        else if (r < 0.45) cost.accept(claude(`m${++message}`, `c${run}-${n}`, Math.floor(random() * 400)))
        else if (r < 0.8) cost.accept(codex(`x${run}-${Math.floor(random() * n + 1)}`, Math.floor(random() * 5000)))
        else cost.accept({ type: 'user', uuid: `p${run}-${n}` })
        const totals = cost.totals()
        const now = { claude: totals.cost, codex: totals.engineCosts.find((c) => c.engine === 'codex')?.usd ?? 0 }
        expect(now.claude).toBeGreaterThanOrEqual(before.claude)
        expect(now.codex).toBeGreaterThanOrEqual(before.codex)
        before = now
      }
    }
  })
})
