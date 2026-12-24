import { describe, expect, it } from 'vitest'
import { computeContextStats, formatCost } from './session-cost'
import { costDisplay } from './cost-display'

describe("the agents' part of a chat's cost", () => {
  const claude = (usd: number) => ({ engine: 'claude', usd, unpricedTokens: 0 })
  const codex = { engine: 'codex', usd: 0.5, unpricedTokens: 2000 }

  it('is named beside the total it belongs to, by engine in the tooltip', () => {
    const server = { cost: 3, engineCosts: [codex], agents: [claude(1.2), codex] }
    const shown = costDisplay(computeContextStats([], true, null, null, undefined, [], server)!)
    expect(shown.parts.map(part => part.text)).toEqual(['$3.00', '$0.500', '2.0K tok'])
    expect(shown.agents).toBe('$1.70 + 2.0K tok')
    expect(shown.tooltip).toContain('of it, agents: Claude $1.20, ChatGPT $0.500 + 2.0K tok')
  })

  it('is not mentioned in a chat without agents', () => {
    const shown = costDisplay({ cost: 3, engineCosts: [] })
    expect(shown).not.toHaveProperty('agents')
    expect(shown.tooltip).not.toContain('agents')
  })
})
describe('engine price tables from the registry in the cost chip', () => {
  const agyUsage = (uuid: string, model: string, input: number, cached: number, output: number) => ({
    type: 'system',
    subtype: 'api_usage',
    engine: 'antigravity',
    uuid,
    model,
    usage: { input_tokens: input, cache_read_input_tokens: cached, output_tokens: output },
  })

  it('prices Antigravity Gemini turns at Gemini list prices and its Claude turns at Anthropic rates', () => {
    const stats = computeContextStats(
      [
        agyUsage('a:1', 'gemini-4-carbon-medium', 1_000_000, 1_000_000, 100_000),
        agyUsage('a:2', 'claude-opus-5-5-high', 1_000_000, 0, 0),
      ] as any,
      true,
      'gemini-4-carbon-medium',
    )!
    expect(stats.cost).toBe(0)
    expect(stats.engineCosts).toHaveLength(1)
    expect(stats.engineCosts[0]!.engine).toBe('antigravity')
    // Carbon $4 in + $0.20 cached + $20 x 0.1 out; Opus 5.5 through agy $4 in.
    expect(stats.engineCosts[0]!.usd).toBeCloseTo(4 + 0.2 + 2 + 4, 9)
    const shown = costDisplay(stats)
    expect(shown.parts).toEqual([{ engine: 'antigravity', text: formatCost(10.2) }])
    expect(shown.tooltip).toContain('Antigravity $10.20')
    expect(shown.tooltip).toContain('Gemini API list prices')
    expect(shown.tooltip).toContain('Claude models at Anthropic API prices')
  })

  it('keeps tokens of a model without a published price, and the table comes from the registry', () => {
    const stats = computeContextStats([agyUsage('a:1', 'gemini-pro-orchestrator', 300, 0, 200)] as any, true, null)!
    expect(stats.engineCosts).toEqual([{ engine: 'antigravity', usd: 0, unpricedTokens: 500 }])
    // A registry that names no table for the engine prices nothing.
    const unpriced = computeContextStats(
      [agyUsage('a:1', 'gemini-4-carbon', 1000, 0, 0)] as any,
      true,
      null,
      null,
      () => 'unpriced',
    )!
    expect(unpriced.engineCosts).toEqual([{ engine: 'antigravity', usd: 0, unpricedTokens: 1000 }])
    // An engine this client does not know is never priced as Claude.
    expect(computeContextStats([{ ...agyUsage('x:1', 'gemini-4-carbon', 1000, 0, 0), engine: 'future' }] as any, true, null)!
      .engineCosts).toEqual([{ engine: 'future', usd: 0, unpricedTokens: 1000 }])
  })

  it("shows the cost an engine reports itself instead of the table's, with what it is", () => {
    const own = (uuid: string, costUsd: number) =>
      ({ type: 'system', subtype: 'engine_cost', engine: 'antigravity', uuid, costUsd, estimated: true })
    const stats = computeContextStats(
      [
        agyUsage('a:1', 'gemini-4-carbon-medium', 1_000_000, 0, 0),
        own('c:1', 0.5),
        agyUsage('a:2', 'gemini-pro-orchestrator', 300, 0, 200),
        own('c:2', 0.25),
        // Malformed amounts are not costs.
        { ...own('c:3', -1) },
        { ...own('c:4', 0), costUsd: 'NaN' },
      ] as any,
      true,
      null,
    )!
    expect(stats.engineCosts).toEqual([
      { engine: 'antigravity', usd: 0.75, unpricedTokens: 0, reported: true, estimated: true },
    ])
    const shown = costDisplay(stats)
    expect(shown.parts).toEqual([{ engine: 'antigravity', text: formatCost(0.75) }])
    expect(shown.tooltip).toBe('Antigravity $0.750: cost reported by Antigravity (its estimate)')
    // A Claude line is never another engine's cost.
    expect(computeContextStats([{ ...own('c:1', 1), engine: undefined }] as any, true, null)).toBeNull()
  })

  it("fills the meter with the engine's own count of its context when it gives one", () => {
    // Live agy 1.5.20: usage 22477 for the turn, agy itself counts 30681 (its
    // /context, and what its auto-compaction compares): the meter said 22.5K.
    const counted = (uuid: string, contextTokens: unknown) =>
      ({ type: 'system', subtype: 'engine_context', engine: 'antigravity', uuid, contextTokens })
    const session = { autoCompactAt: 469_200 }
    const turn = agyUsage('a:1', 'gemini-4-neon-high', 22_477, 0, 23)
    expect(computeContextStats([turn] as any, true, null, session)!.used).toBe(22_477)
    const live = computeContextStats([turn, counted('x:1', 30_681)] as any, true, null, session)!
    expect(live.used).toBe(30_681)
    expect(live.pct).toBe(Math.round((30_681 / 1_000_000) * 100))
    // The newest line speaks: a later turn's usage without a count replaces it.
    expect(computeContextStats([turn, counted('x:1', 30_681), agyUsage('a:2', 'gemini-4-neon-high', 23_000, 0, 5)] as any, true, null, session)!.used).toBe(23_000)
    // After a compaction agy's count of the compacted window is the meter.
    const compacted = [turn, counted('x:1', 30_681), { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'manual' } }, counted('x:2', 31_300)]
    expect(computeContextStats(compacted as any, true, null, session)).toMatchObject({ used: 31_300, freshness: 'usage' })
    // Malformed counts and Claude lines are ignored; the cost stays the usage's.
    const bad = computeContextStats([turn, counted('x:3', -5), counted('x:4', 'many'), { ...counted('x:5', 99_999), engine: undefined }] as any, true, null, session)!
    expect(bad.used).toBe(22_477)
    expect(live.engineCosts).toEqual(computeContextStats([turn] as any, true, null, session)!.engineCosts)
  })

  it('rev59-7/8 keeps cumulative conversation totals across compacts and starts a new total after clear', () => {
    const own = (uuid: string, conversationId: string, costUsd: number) => ({
      type: 'system', subtype: 'engine_cost', engine: 'antigravity', uuid, conversationId, costUsd, costMode: 'cumulative',
    })
    const rows = [
      { ...agyUsage('u1', 'gemini-4-carbon', 1000, 0, 0), conversationId: 'before-clear' },
      own('c1', 'before-clear', 0.1), own('c2', 'before-clear', 0), own('c3', 'before-clear', 0.1),
      { type: 'system', subtype: 'compact_boundary' },
      { ...agyUsage('u2', 'gemini-4-carbon', 200, 0, 0), conversationId: 'after-clear' },
      own('c4', 'after-clear', 0), own('c5', 'after-clear', 0.04),
      // This later request is not covered by a native report.
      { ...agyUsage('u3', 'unknown-model', 300, 0, 0), conversationId: 'after-clear' },
    ]
    for (const segment of [rows.slice(0, 4), rows.slice(5)]) {
      const stats = computeContextStats(segment as any, true, null, null, undefined, rows as any)!
      expect(stats.engineCosts[0]!.usd).toBeCloseTo(0.14, 9)
      expect(stats.engineCosts[0]!.unpricedTokens).toBe(300)
    }
  })

  it('rev59-7 preserves pending usage through a temporary zero native total', () => {
    const own = (uuid: string, costUsd: number) => ({ type: 'system', subtype: 'engine_cost', engine: 'antigravity', uuid, costUsd, costMode: 'cumulative' })
    const rows = [agyUsage('one', '', 1000, 0, 0), own('c1', 0.1), agyUsage('two', '', 2000, 0, 0), own('zero', 0), own('c2', 0.14)]
    expect(computeContextStats(rows as any, true, null)!.engineCosts).toEqual([
      { engine: 'antigravity', usd: expect.closeTo(0.14, 9), unpricedTokens: 0, reported: true, estimated: false },
    ])
  })

  // The checkpoint names no model: it is priced as the response before it.
  const twice = expect.closeTo(['response', 'checkpoint'].reduce((sum, id, i) =>
    sum + computeContextStats([agyUsage(id, 'gemini-4-carbon', i ? 7000 : 1000, 0, 50)] as any, false, null)!.engineCosts[0]!.usd, 0), 9)

  it('rev59-10 excludes an old untagged CHECKPOINT from the archived context, retaining its cost', () => {
    const identity = { sessionId: 'old', parentUuid: 'parent', timestamp: '2026-12-01T12:00:00Z' }
    const rows = [agyUsage('response', 'gemini-4-carbon', 1000, 0, 50),
      { ...agyUsage('checkpoint', '', 7000, 0, 50), ...identity },
      { type: 'system', subtype: 'compact_boundary', engine: 'antigravity', uuid: 'boundary', ...identity }]
    expect(computeContextStats(rows as any, false, null)).toMatchObject({ used: 1000, engineCosts: [{ unpricedTokens: 0, modelEstimated: true, usd: twice }] })
  })

  it('rev59-10 keeps service usage in cost without replacing post-compact native context', () => {
    const rows = [
      agyUsage('response', 'gemini-4-carbon', 1000, 0, 50),
      { type: 'system', subtype: 'compact_boundary' },
      { ...agyUsage('checkpoint', '', 7000, 0, 50), usageKind: 'service' },
      { type: 'system', subtype: 'engine_context', engine: 'antigravity', contextTokens: 400 },
    ]
    expect(computeContextStats(rows as any, true, null)).toMatchObject({
      used: 400, freshness: 'usage', engineCosts: [{ unpricedTokens: 0, modelEstimated: true, usd: twice }],
    })
  })
})
