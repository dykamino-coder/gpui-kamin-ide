import { describe, it, expect } from 'vitest'
import { computeContextStats, contextLimitForModel, costDisplay, costForUsage, formatCost, tierForModel } from './session-cost'

describe('cache TTL and side-call accounting', () => {
  it('matches real CLI one-hour writes and prices mixed TTLs independently', () => {
    const tier = tierForModel('claude-haiku-5-5')
    expect(costForUsage({ input_tokens: 2, output_tokens: 4,
      cache_creation_input_tokens: 57871,
      cache_creation: { ephemeral_1h_input_tokens: 57871 } }, tier)).toBeCloseTo(0.0115764, 10)
    const mixed = { cache_creation_input_tokens: 1000,
      cache_creation: { ephemeral_5m_input_tokens: 600, ephemeral_1h_input_tokens: 400 } }
    expect(costForUsage(mixed, tier)).toBeCloseTo((600 * 0.125 + 400 * 0.2) / 1e6, 10)
    expect(costForUsage({ cache_creation_input_tokens: 1000 }, tier)).toBeCloseTo(0.000125, 10)
  })

  it('counts side-calls and final streaming output once while retaining main context', () => {
    const main = turn('main', 1000, { output: 10 })
    const final = turn('main', 1000, { output: 100 })
    const child = { ...turn('child', 90000, { output: 200 }), isSidechain: true }
    const stats = computeContextStats([main, child, final, child], true, TAB_MODEL)!
    expect(stats.used).toBe(1000)
    expect(stats.cost).toBeCloseTo(costForUsage(final.message.usage, tierForModel(TAB_MODEL)) +
      costForUsage(child.message.usage, tierForModel(TAB_MODEL)), 10)
  })
})

// One assistant turn on the 1M Opus tier. `used` = input + cache_read + cache_creation.
const turn = (msgId: string, inputTok: number, opts: { output?: number; cacheRead?: number } = {}) => ({
  type: 'assistant',
  model: 'claude-opus-5',
  message: {
    id: msgId,
    usage: {
      input_tokens: inputTok,
      output_tokens: opts.output ?? 0,
      cache_read_input_tokens: opts.cacheRead ?? 0,
      cache_creation_input_tokens: 0,
    },
  },
})

const TAB_MODEL = 'claude-opus-5' // 1M нативно (4.8[1m]-вариантов больше нет)

describe('computeContextStats — live segment tracks the LATEST turn (the /compact-freeze fix)', () => {
  it('after a /compact the bar follows the window DOWN, not stuck at the pre-compact peak', () => {
    // context climbed to 994K, /compact collapsed it, post-compact turns are ~64K.
    const entries = [
      turn('m1', 500_000),
      turn('m2', 994_000), // pre-compact high-water mark
      turn('m3', 64_000),  // first post-compact turn
      turn('m4', 66_000),  // latest
    ]
    const s = computeContextStats(entries, /* isLiveSegment */ true, TAB_MODEL)!
    expect(s.used).toBe(66_000)         // latest, NOT the 994K peak
    expect(s.pct).toBe(7)               // 66K / 1M
    expect(s.limit).toBe(1_000_000)
  })

  it('keeps moving as new turns arrive (does not latch)', () => {
    expect(computeContextStats([turn('m1', 994_000), turn('m2', 60_000)], true, TAB_MODEL)!.used).toBe(60_000)
    expect(computeContextStats([turn('m1', 994_000), turn('m2', 70_000)], true, TAB_MODEL)!.used).toBe(70_000)
  })
})

describe('computeContextStats — archived segment keeps the PEAK', () => {
  it('shows how full the sub-conversation got before it was compacted', () => {
    const entries = [turn('m1', 500_000), turn('m2', 994_000), turn('m3', 300_000)]
    const s = computeContextStats(entries, /* isLiveSegment */ false, TAB_MODEL)!
    expect(s.used).toBe(994_000) // peak, not the 300K tail
    expect(s.pct).toBe(99)
  })
})

describe('computeContextStats — general', () => {
  it('returns null when no assistant turn carries usage', () => {
    expect(computeContextStats([{ type: 'user' }, { type: 'assistant' }], true, TAB_MODEL)).toBeNull()
  })

  it('skips <synthetic> rows so the bar does not collapse to 0%', () => {
    const entries = [
      turn('m1', 64_000),
      { type: 'assistant', model: '<synthetic>', message: { id: 's', usage: { input_tokens: 0 } } },
    ]
    expect(computeContextStats(entries, true, TAB_MODEL)!.used).toBe(64_000)
  })

  it('dedups cost by message.id (parallel tool_use blocks share one usage)', () => {
    // Same turn emitted as 3 rows sharing message.id — cost counted once.
    const one = computeContextStats([turn('m1', 1000, { output: 1000 })], true, TAB_MODEL)!.cost
    const three = computeContextStats(
      [turn('m1', 1000, { output: 1000 }), turn('m1', 1000, { output: 1000 }), turn('m1', 1000, { output: 1000 })],
      true, TAB_MODEL)!.cost
    expect(three).toBeCloseTo(one, 10)
  })

  it('Opus 5: 1M window нативно, без [1m]-тега', () => {
    const s = computeContextStats([turn('m1', 500_000)], true, TAB_MODEL)!
    expect(s.limit).toBe(1_000_000)
    expect(s.pct).toBe(50)
  })
})

describe('Opus 5.5 estimates', () => {
  it('uses the new published pricing without changing historical Opus 5 costs', () => {
    expect(tierForModel('claude-opus-5-5')).toEqual({ input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2, fast: 2 })
    expect(tierForModel('claude-opus-5')).toEqual({ input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5, fast: 2 })
  })

  it('uses the native 1M context window for Opus 5.5', () => {
    expect(contextLimitForModel('claude-opus-5-5')).toBe(1_000_000)
  })
})

describe('Fable 5.2 estimates', () => {
  it('uses the published rates and native 1M window', () => {
    expect(tierForModel('claude-fable-5-2')).toEqual({ input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2, fast: 2 })
    expect(contextLimitForModel('claude-fable-5-2')).toBe(1_000_000)
  })

  it('bills fast-mode turns at 2x for Fable 5.2 and Opus 5.5 only', () => {
    const usage = { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 1_000_000 }
    const fable = tierForModel('claude-fable-5-2')
    // 8 + 4 + 0.2 standard; 16 + 8 + 0.4 fast (CLI 2.1.322 fast table)
    expect(costForUsage(usage, fable)).toBeCloseTo(12.2, 6)
    expect(costForUsage({ ...usage, speed: 'fast' }, fable)).toBeCloseTo(24.4, 6)
    expect(costForUsage({ ...usage, speed: null }, fable)).toBeCloseTo(12.2, 6)
    expect(costForUsage({ ...usage, speed: 'fast' }, tierForModel('claude-opus-5-5'))).toBeCloseTo(2 * (4 + 2 + 0.2), 6)
    expect(costForUsage({ ...usage, speed: 'fast' }, tierForModel('claude-fable-5-1'))).toBeCloseTo(10 + 5 + 0.25, 6)
  })
})

describe('Fable 5.1 estimates', () => {
  it('uses the published cache-read rate and native 1M window', () => {
    expect(tierForModel('claude-fable-5-1')).toEqual({ input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 })
    expect(contextLimitForModel('claude-fable-5-1')).toBe(1_000_000)
  })
})

it.each(['opus', 'sonnet'])('preserves pricing and 1M context for %s 5.6', family => {
  const id = 'claude-' + family + '-5-6'
  expect(tierForModel(id)).toEqual(tierForModel('claude-' + family + '-5-5'))
  expect(contextLimitForModel(id)).toBe(1_000_000)
})

describe('Sonnet 5.5 estimates', () => {
  it('uses the published Sonnet 5 rates without repricing older Sonnet logs', () => {
    expect(tierForModel('claude-sonnet-5-5')).toEqual({ input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 })
    expect(tierForModel('claude-sonnet-5')).toEqual({ input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 })
    expect(tierForModel('claude-sonnet-4-6')).toEqual({ input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 })
  })

  it('uses the native 1M context window for Sonnet 5.5', () => {
    expect(contextLimitForModel('claude-sonnet-5-5')).toBe(1_000_000)
  })
})

describe('Haiku 5.5 estimates', () => {
  it('prices prompts up to 100K at the base rate and longer prompts at the long rate', () => {
    const tier = tierForModel('claude-haiku-5-5')
    // 50K input + 10K output: 0.05 * 0.1 + 0.01 * 0.5
    expect(costForUsage({ input_tokens: 50_000, output_tokens: 10_000 }, tier)).toBeCloseTo(0.01, 6)
    // 150K prompt (cache read counts toward it): whole request at $0.50/$2.50, reads $0.05
    expect(
      costForUsage({ input_tokens: 50_000, cache_read_input_tokens: 100_000, output_tokens: 10_000 }, tier),
    ).toBeCloseTo(0.05 * 0.5 + 0.1 * 0.05 + 0.01 * 2.5, 6)
    // Haiku 4.5 logs keep their own flat rate
    expect(tierForModel('claude-haiku-4-5')).toEqual({ input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 })
  })

  it('uses the 1M context window for Haiku 5.5 and keeps Haiku 4.5 at 200K', () => {
    expect(contextLimitForModel('claude-haiku-5-5')).toBe(1_000_000)
    expect(contextLimitForModel('claude-haiku-4-5')).toBe(200_000)
  })
})

describe('context meter limit: full CLI window, then model estimate', () => {
  // Owner report 2026-11-11: "CTX 100% 282.2K" on a 1M Fable/Opus session. The
  // tab carried a CLI alias and the turns no recognised id, so the name table
  // fell back to 200K although the CLI itself knew the window.
  const aliasTurn = (msgId: string, inputTok: number) => ({ ...turn(msgId, inputTok), model: undefined })

  it('measures full-window occupancy and keeps the compact threshold separate', () => {
    const session = { autoCompactAt: 469_200, contextWindowSize: 1_000_000 }
    const s = computeContextStats([aliasTurn('m1', 330_000)], true, 'fable', session)!
    expect(s).toMatchObject({ limit: 1_000_000, limitSource: 'cli', pct: 33, autoCompactPercent: 47 })
    // Archived segments retain their full model window.
    expect(computeContextStats([turn('m1', 469_200)], false, TAB_MODEL, session)).toMatchObject({
      limit: 1_000_000, limitSource: 'model', pct: 47, autoCompactPercent: null,
    })
  })

  it('uses the CLI model window on the live segment when an older server sends no compact point', () => {
    const s = computeContextStats([aliasTurn('m1', 282_200)], true, 'fable', { contextWindowSize: 1_000_000 })!
    expect(s).toMatchObject({ limit: 1_000_000, limitSource: 'cli', pct: 28 })
    // The CLI wins even where the name table says otherwise.
    expect(computeContextStats([turn('m1', 150_000)], true, 'claude-opus-5-5', { contextWindowSize: 200_000 })!.pct).toBe(75)
  })

  it('keeps the estimate for archived segments and for missing or invalid sizes', () => {
    const archived = computeContextStats([turn('m1', 150_000)], false, TAB_MODEL, { contextWindowSize: 200_000 })!
    expect(archived).toMatchObject({ limit: 1_000_000, limitSource: 'model' })
    for (const size of [null, undefined, 0, -1, 1.5, Number.NaN]) {
      const session = { autoCompactAt: size, contextWindowSize: size }
      expect(computeContextStats([turn('m1', 150_000)], true, TAB_MODEL, session)!.limitSource).toBe('model')
    }
    expect(computeContextStats([turn('m1', 150_000)], true, TAB_MODEL, null)!.limitSource).toBe('model')
  })

  it('falls back to the family window for CLI aliases and unrecognised ids', () => {
    // Before the fix each of these read 100% at 282.2K (limit 200K).
    for (const tabModel of ['fable', 'opus', 'sonnet', 'haiku', 'default', 'best', 'opusplan', 'fable[1m]']) {
      const s = computeContextStats([aliasTurn('m1', 282_200)], true, tabModel)!
      expect(s, tabModel).toMatchObject({ limit: 1_000_000, limitSource: 'model', pct: 28 })
    }
    for (const id of ['claude-fable-5-2', 'claude-fable-5-2-20261101', 'fable-5-2', 'claude-opus-5-5',
      'us.anthropic.claude-opus-5-5-v1:0', 'anthropic/claude-sonnet-5.5', 'claude-mythos-5', '']) {
      expect(contextLimitForModel(id), id).toBe(1_000_000)
    }
  })

  it('keeps pre-5 families at 200K unless they ran the [1m] variant', () => {
    for (const id of ['claude-opus-4-8', 'claude-opus-4', 'claude-opus-4-20250514', 'claude-sonnet-4-6',
      'claude-haiku-4-5', 'claude-3-5-sonnet-20241022', 'claude-3-opus-20240229', 'claude-2.1',
      'claude-instant-1.2', 'us.anthropic.claude-sonnet-4-6-v1:0']) {
      expect(contextLimitForModel(id), id).toBe(200_000)
    }
    expect(contextLimitForModel('claude-opus-4-8[1m]')).toBe(1_000_000)
    expect(contextLimitForModel('claude-sonnet-4-6[1m]')).toBe(1_000_000)
  })
})
describe('ChatGPT (codex) responses in the cost and context chip', () => {
  const usageLine = (uuid: string, model: string, input: number, cached: number, output: number, window = 258000) => ({
    type: 'system',
    subtype: 'api_usage',
    engine: 'codex',
    uuid,
    model,
    contextWindow: window,
    usage: { input_tokens: input, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: output },
  })
  const item = { type: 'assistant', engine: 'codex', message: { id: 'm', model: 'gpt-5.5', content: [] } }

  it('prices codex at the OpenAI API equivalent apart from Claude and sizes the bar by its window', () => {
    const claude = turn('c1', 1000, { output: 10 })
    const stats = computeContextStats(
      [claude, item, usageLine('usage:t:1', 'gpt-5.5', 1000, 9000, 100), item] as any,
      true,
      'gpt-5.5',
    )!
    expect(stats.cost).toBeCloseTo(costForUsage(claude.message.usage, tierForModel('claude-opus-5')), 10)
    expect(stats.engineCosts).toHaveLength(1)
    expect(stats.engineCosts[0]!.usd).toBeCloseTo((1000 * 5 + 9000 * 0.5 + 100 * 30) / 1e6, 10)
    expect(stats.engineCosts[0]!.unpricedTokens).toBe(0)
    expect(stats).toMatchObject({ used: 10000, limit: 258000, limitSource: 'engine', model: 'gpt-5.5' })
    const shown = costDisplay(stats)
    // Each amount is its agent's; the chip text carries no "≈", "~", "API" or "estimate".
    expect(shown.parts.map((p) => p.engine)).toEqual(['claude', 'codex'])
    for (const p of shown.parts) expect(p.text).toMatch(/^\$[\d.]+$/)
    expect(shown.tooltip).toContain('ChatGPT $')
    expect(shown.tooltip).toContain('billed by the plan')
    expect(shown.tooltip).toContain('OpenAI API list prices')
  })

  it('a chat switched from Claude measures codex context by the codex window, not the old auto-compact point', () => {
    const claudeSession = { autoCompactAt: 900_000, contextWindowSize: 1_000_000 }
    const entries = [turn('c1', 400_000), usageLine('usage:t:1', 'gpt-5.5', 800, 25_000, 50)] as any
    expect(computeContextStats(entries, true, 'gpt-5.5', claudeSession)).toMatchObject({
      used: 25_800, limit: 258_000, limitSource: 'engine', pct: 10,
    })
    // Back on Claude: its own full model window applies.
    const back = [...entries, turn('c2', 450_000)]
    expect(computeContextStats(back, true, 'claude-opus-5', claudeSession)).toMatchObject({ limit: 1_000_000, limitSource: 'cli', pct: 45 })
  })

  it('after an engine switch the context waits for the joining engine instead of showing the leaving one', () => {
    const sw = (engine: string) => ({ type: 'system', subtype: 'engine_switch', engine }) as any
    // Claude → ChatGPT: no codex answer yet.
    const toGpt = [turn('c1', 400_000), sw('codex')] as any
    expect(computeContextStats(toGpt, true, 'gpt-5.5')).toMatchObject({ used: null, pct: null, freshness: 'switch' })
    // Its first answer brings its own numbers.
    expect(computeContextStats([...toGpt, usageLine('usage:t:1', 'gpt-5.5', 800, 25_000, 50)], true, 'gpt-5.5'))
      .toMatchObject({ used: 25_800, freshness: 'usage', limit: 258_000 })
    // ChatGPT → Claude: the codex numbers do not stay either.
    const toClaude = [usageLine('usage:t:1', 'gpt-5.5', 800, 25_000, 50), sw('claude')] as any
    expect(computeContextStats(toClaude, true, 'claude-opus-5')).toMatchObject({ used: null, freshness: 'switch' })
    // The cost of the earlier engine still counts.
    expect(computeContextStats(toClaude, true, 'claude-opus-5')!.engineCosts[0]!.usd).toBeGreaterThan(0)
    // An archived segment is not live: it keeps its peak.
    expect(computeContextStats(toGpt, false, 'gpt-5.5')).toMatchObject({ used: 400_000 })
    // Same-engine model switch keeps the live session's context occupancy.
    const inEngine = [
      turn('c1', 400_000),
      {
        type: 'system',
        subtype: 'engine_switch',
        fromEngine: 'claude',
        fromModel: 'claude-sonnet-5-5',
        engine: 'claude',
        model: 'claude-opus-5-5',
      },
    ] as any
    expect(computeContextStats(inEngine, true, 'claude-opus-5-5')).toMatchObject({
      used: 400_000,
      freshness: 'usage',
    })
  })

  it('shows tokens without a price for a model with no published API price', () => {
    const stats = computeContextStats([usageLine('usage:t:1', 'codex-future', 1500, 0, 500)] as any, true, null)!
    expect(stats.cost).toBe(0)
    expect(stats.engineCosts).toEqual([{ engine: 'codex', usd: 0, unpricedTokens: 2000 }])
    expect(costDisplay(stats).parts).toEqual([{ engine: 'codex', text: '2.0K tok' }])
    // A chat of one engine shows that engine's icon before its one amount.
    // No engine reported usage: no amount and no engine icon, the chip says so.
    expect(costDisplay({ cost: 0, engineCosts: [] })).toMatchObject({ parts: [], text: 'no data' })
    expect(costDisplay({ cost: 0.5, engineCosts: [] }).parts).toEqual([
      { engine: 'claude', text: formatCost(0.5) },
    ])
    expect(costDisplay({ cost: 0, engineCosts: [{ engine: 'codex', usd: 0.09, unpricedTokens: 0 }] }).parts).toEqual([
      { engine: 'codex', text: formatCost(0.09) },
    ])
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
