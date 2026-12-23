// The price table's part of an engine's cost: what one request's tokens add to
// it, and what they take back when the engine reports the request itself.

import { anthropicRate } from './anthropic-pricing.js'
import { apiEquivalentCost, type PricingTable } from './engine-pricing.js'
import { isLongOpenAiRequest } from './openai-pricing.js'

export interface TableShare {
  usd: number
  unpricedTokens: number
  /** Lines priced by the table, still uncovered by a report. */
  priced: number
  /** Of these, lines priced by the nearest answer's model. */
  nearest?: number
}

export interface Tokens {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
}

/** One request at `model`'s list price; without one its tokens stay tokens.
 *  `nearest`: the request named no model, `model` is the nearest answer's. */
export function priceTokens(table: PricingTable, model: string | null, t: Tokens, nearest: boolean): TableShare {
  const usd = model ? apiEquivalentCost(table, model, t, isLongOpenAiRequest(t), anthropicRate) : null
  if (usd === null) {
    return { usd: 0, unpricedTokens: t.input + t.cacheRead + t.cacheWrite + t.output, priced: 0, nearest: 0 }
  }
  return { usd, unpricedTokens: 0, priced: 1, nearest: nearest ? 1 : 0 }
}

export function add(into: TableShare, share: TableShare): void {
  into.usd += share.usd
  into.unpricedTokens += share.unpricedTokens
  into.priced += share.priced
  into.nearest = (into.nearest ?? 0) + (share.nearest ?? 0)
}

export function subtract(from: TableShare, share: TableShare): void {
  from.usd -= share.usd
  from.unpricedTokens -= share.unpricedTokens
  from.priced -= share.priced
  from.nearest = (from.nearest ?? 0) - (share.nearest ?? 0)
}
