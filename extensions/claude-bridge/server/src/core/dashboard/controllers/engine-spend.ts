// ============================================================================
// What every engine's usage cost, for the dashboard's spend views (users list,
// Spend card and chart). One accumulator per engine, the same for all of them:
// which price applies is the engine registry's table (EngineDescriptor.pricing),
// never the engine's name.
//
// Two sources, joined by the usage records each native report covers:
//  - the price table: tokens of the rollup at the table's list prices (Anthropic
//    with its long-prompt and 1-hour cache rates); a model without a published
//    price keeps its tokens, never a guess;
//  - the engine's own figure: `system/engine_cost` lines (agy's status line
//    estimate), stored in `engine_costs`. Allocations retain each covered
//    request's timestamp. Only those requests replace table-priced usage;
//    uncovered requests still use the registry's prices or remain unpriced.
//    Chat counters and the dashboard fold the same conversation observations.
// ============================================================================

import {
  apiEquivalentCost,
  pricesAsOf,
  pricingBasis,
  pricingNote,
  type PricingTable,
} from '../../../shared/engine-pricing'
import type { EngineSpend } from '@kamin/bridge-contracts/engine-spend'
import { engineDescriptor, isDashboardEngineId } from '../../engine/engines'

export type { EngineSpend } from '@kamin/bridge-contracts/engine-spend'

interface CostTier {
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
}
// Anthropic published base rates per 1M tokens. Keep aligned with the KaminIDE
// webview's session-cost helper so dashboard cost ≈ client.
const TIER_3_15: CostTier = { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 }
const TIER_2_10: CostTier = { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 }
const TIER_15_75: CostTier = { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 }
const TIER_5_25: CostTier = { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 }
const TIER_4_20: CostTier = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 }
const TIER_FABLE_5_1: CostTier = { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 }
// Standard speed. Fast-mode turns cost 2× but the accounting rows carry no
// speed, so the dashboard keeps the standard rate (the webview applies 2×).
const TIER_FABLE_5_2: CostTier = { input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2 }
const TIER_HAIKU: CostTier = { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
// Haiku 5.5 up to a 100K-token prompt; above it every rate is 5× (long_prompt).
const TIER_HAIKU_5_5: CostTier = { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 }

export function tierForModel(model: string | null | undefined): CostTier {
  const m = (model || '').toLowerCase()
  if (m.includes('haiku-5')) return TIER_HAIKU_5_5
  if (m.includes('haiku')) return TIER_HAIKU
  if (m.includes('fable-5-2')) return TIER_FABLE_5_2
  if (m.includes('fable-5-1')) return TIER_FABLE_5_1
  if (m.includes('opus-5-5')) return TIER_4_20
  // Opus 5 and legacy 4.5+ use the previous rate.
  if (m.includes('opus-5')) return TIER_5_25
  if (m.includes('opus-4')) {
    // 4.x остаётся ТОЛЬКО для стоимости старых логов (из пикера выпилен).
    if (m.includes('opus-4-5') || m.includes('opus-4-6') || m.includes('opus-4-7') || m.includes('opus-4-8'))
      return TIER_5_25
    return TIER_15_75
  }
  if (m.includes('sonnet-5-5')) return { ...TIER_2_10, cacheRead: 0.1 }
  if (m.includes('sonnet-5')) return TIER_2_10
  return TIER_3_15
}

/** One (model, engine, rate flags) group of rollup tokens. */
export interface SpendRow {
  model: string
  engine: string
  long_prompt?: boolean
  long_context?: boolean
  input_tokens: bigint | number
  output_tokens: bigint | number
  cache_read_tokens: bigint | number
  cache_write_tokens: bigint | number
  cache_write_1h_tokens?: bigint | number
}

/** The registry's price table of an engine; an engine this server does not
 *  register has no price (its tokens stay tokens). */
export function pricingOf(engine: string): PricingTable {
  return isDashboardEngineId(engine) ? engineDescriptor(engine).pricing : 'unpriced'
}

/** USD of a row under `table`, or null when the table has no price for its model. */
export function tableCost(table: PricingTable, r: SpendRow): number | null {
  if (!r.model) return null
  const t = {
    input: Number(r.input_tokens ?? 0),
    output: Number(r.output_tokens ?? 0),
    cacheRead: Number(r.cache_read_tokens ?? 0),
    cacheWrite: Number(r.cache_write_tokens ?? 0),
  }
  if (table !== 'anthropic') return apiEquivalentCost(table, r.model, t, Boolean(r.long_context), tierForModel)
  const base = tierForModel(r.model)
  const k = r.model.includes('haiku-5') && r.long_prompt ? 5 : 1
  const hour = Number(r.cache_write_1h_tokens ?? 0)
  return (
    (t.input * base.input * k +
      t.output * base.output * k +
      t.cacheRead * base.cacheRead * k +
      t.cacheWrite * base.cacheWrite * k +
      hour * (2 * base.input - base.cacheWrite) * k) /
    1_000_000
  )
}

export interface SpendAcc {
  pricing: PricingTable
  /** Table-priced USD of the sessions without the engine's own figure. */
  tableUsd: number
  /** The engine's own figure, summed over the sessions it reported. */
  reportedUsd: number
  /** Whether the engine called any of its figures an estimate. */
  estimated: boolean
  /** Tokens of models without a published price, by model. */
  unpriced: Map<string, number>
}

export function newSpend(engine: string): SpendAcc {
  return { pricing: pricingOf(engine), tableUsd: 0, reportedUsd: 0, estimated: false, unpriced: new Map() }
}

/** Adds (sign 1) or removes (sign -1, a session the engine priced itself) a row. */
export function addTableRow(acc: SpendAcc, r: SpendRow, sign: 1 | -1 = 1): void {
  const usd = tableCost(acc.pricing, r)
  if (usd !== null) {
    acc.tableUsd += sign * usd
    return
  }
  const tokens =
    Number(r.input_tokens ?? 0) +
    Number(r.output_tokens ?? 0) +
    Number(r.cache_read_tokens ?? 0) +
    Number(r.cache_write_tokens ?? 0)
  acc.unpriced.set(r.model, (acc.unpriced.get(r.model) ?? 0) + sign * tokens)
}

export function addReported(acc: SpendAcc, usd: number, estimated: boolean): void {
  acc.reportedUsd += usd
  acc.estimated ||= estimated
}

// Removing a reported session's rows can leave float dust below a cent's
// millionth; a negative or dust remainder is zero.
const clean = (n: number): number => (n > 1e-9 ? n : 0)

export function spendSummary(acc: SpendAcc): EngineSpend {
  const unpriced = [...acc.unpriced].filter(([, tokens]) => tokens > 0)
  return {
    usd: clean(acc.tableUsd) + acc.reportedUsd,
    reportedUsd: acc.reportedUsd,
    estimated: acc.estimated,
    unpricedTokens: unpriced.reduce((sum, [, tokens]) => sum + tokens, 0),
    unpricedModels: unpriced.map(([model]) => model).sort(),
    pricesAsOf: pricesAsOf(acc.pricing),
    note: pricingNote(acc.pricing),
    basis: pricingBasis(acc.pricing),
  }
}

/** Accumulators keyed by any string (user, hour), then by engine id. */
export class SpendBook {
  readonly byKey = new Map<string, Map<string, SpendAcc>>()

  at(key: string, engine: string): SpendAcc {
    const engines = this.byKey.get(key) ?? new Map<string, SpendAcc>()
    this.byKey.set(key, engines)
    const acc = engines.get(engine) ?? newSpend(engine)
    engines.set(engine, acc)
    return acc
  }

  summaries(key: string): Record<string, EngineSpend> {
    return Object.fromEntries([...(this.byKey.get(key) ?? [])].map(([engine, acc]) => [engine, spendSummary(acc)]))
  }
}
