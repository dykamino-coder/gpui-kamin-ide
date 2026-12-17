// ============================================================================
// The price of one engine's usage lines, by the price table the engine
// registry names for it (EngineDescriptor.pricing). Callers ask by table, never
// by engine name, so a newly registered engine is priced by its descriptor.
//
// Every table except Anthropic's prices tokens a plan bills: the amount is the
// API equivalent at list prices, and a model without a published price stays
// tokens (null here). An engine that runs Anthropic models through its own
// account (Antigravity offers Claude Opus/Sonnet) prices those at Anthropic's
// rates, still as the API equivalent. The Anthropic rate tables stay with each
// caller (server dashboard, webview cost bar), which pass theirs in.
// Shared by the server (dashboard) and the webview (chat cost bar).
// ============================================================================

import { GEMINI_PRICES_AS_OF, geminiCost } from './gemini-pricing.js'
import { OPENAI_PRICES_AS_OF, openAiCost, type EngineTokens } from './openai-pricing.js'

export type PricingTable = 'anthropic' | 'openai' | 'google' | 'unpriced'

export const PRICING_TABLES: readonly PricingTable[] = ['anthropic', 'openai', 'google', 'unpriced']

export function isPricingTable(value: unknown): value is PricingTable {
  return (PRICING_TABLES as readonly unknown[]).includes(value)
}

/** Anthropic base rates of a model, per 1M tokens. */
export interface AnthropicBaseRate {
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
}

/** An Anthropic model id as another provider's CLI names it (`claude-opus-5-5-high`). */
export function isAnthropicModel(model: string | null | undefined): boolean {
  return /^(?:anthropic\/)?claude-/i.test((model ?? '').trim())
}

function anthropicCost(rate: AnthropicBaseRate, t: EngineTokens): number {
  return (
    (t.input * rate.input + t.cacheRead * rate.cacheRead + t.cacheWrite * rate.cacheWrite + t.output * rate.output) /
    1_000_000
  )
}

/** API-equivalent USD of an engine usage line's tokens under `table`, or null
 *  when the table has no price for the model. `longContext`: the tokens were
 *  long-context requests (OpenAI's tier); `anthropic`: the caller's Anthropic
 *  base rates for a model id. */
export function apiEquivalentCost(
  table: PricingTable,
  model: string | null | undefined,
  t: EngineTokens,
  longContext: boolean,
  anthropic: (model: string) => AnthropicBaseRate,
): number | null {
  switch (table) {
    case 'anthropic':
      return model ? anthropicCost(anthropic(model), t) : null
    case 'openai':
      return openAiCost(model, t, longContext)
    case 'google':
      if (isAnthropicModel(model)) return anthropicCost(anthropic(model!), t)
      return geminiCost(model, t)
    case 'unpriced':
      return null
  }
}

/** Date of the list prices a table uses; null for a table without prices. */
export function pricesAsOf(table: PricingTable): string | null {
  return table === 'openai' ? OPENAI_PRICES_AS_OF : table === 'google' ? GEMINI_PRICES_AS_OF : null
}

/** A table's amount in a few words, for a card's caption. */
export function pricingBasis(table: PricingTable): string {
  switch (table) {
    case 'anthropic':
      return 'Anthropic API prices'
    case 'openai':
      return 'OpenAI API list-price equivalent'
    case 'google':
      return 'Gemini API list-price equivalent'
    case 'unpriced':
      return 'No published API price'
  }
}

/** What a table's amount means, for tooltips ("<engine> $x: <note>"). */
export function pricingNote(table: PricingTable): string {
  switch (table) {
    case 'anthropic':
      return 'session cost at Anthropic API prices'
    case 'openai':
      return `billed by the plan; this is the equivalent at OpenAI API list prices as of ${OPENAI_PRICES_AS_OF}`
    case 'google':
      return (
        `billed by the plan; this is the equivalent at Gemini API list prices as of ${GEMINI_PRICES_AS_OF} ` +
        '(Claude models at Anthropic API prices)'
      )
    case 'unpriced':
      return 'no published API price'
  }
}
