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
} from '@kamin/bridge-contracts/engine-pricing'
import { anthropicCost, anthropicRate } from '@kamin/bridge-contracts/anthropic-pricing'
import type { EngineSpend } from '@kamin/bridge-contracts/engine-spend'
import { engineDescriptor, isDashboardEngineId } from '../../engine/engines'

export type { EngineSpend } from '@kamin/bridge-contracts/engine-spend'

/** The shared Anthropic rates of a model (also the chat cost bar's). Aggregated
 *  rows carry no speed, so fast-mode turns are priced at the standard rate. */
export const tierForModel = anthropicRate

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
  estimated_tokens?: bigint | number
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
  return anthropicCost(
    anthropicRate(r.model),
    { ...t, cacheWrite1h: Number(r.cache_write_1h_tokens ?? 0) },
    { longPrompt: Boolean(r.long_prompt) },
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
  /** Tokens priced by the model of the nearest response. */
  estimatedModelTokens: number
}

export function newSpend(engine: string): SpendAcc {
  return {
    pricing: pricingOf(engine),
    tableUsd: 0,
    reportedUsd: 0,
    estimated: false,
    unpriced: new Map(),
    estimatedModelTokens: 0,
  }
}

/** Adds (sign 1) or removes (sign -1, a session the engine priced itself) a row. */
export function addTableRow(acc: SpendAcc, r: SpendRow, sign: 1 | -1 = 1): void {
  const usd = tableCost(acc.pricing, r)
  if (usd !== null) {
    acc.tableUsd += sign * usd
    acc.estimatedModelTokens += sign * Number(r.estimated_tokens ?? 0)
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
    ...(acc.estimatedModelTokens > 0 ? { estimatedModelTokens: acc.estimatedModelTokens } : {}),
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
