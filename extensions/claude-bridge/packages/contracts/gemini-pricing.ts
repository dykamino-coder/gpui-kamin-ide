// ============================================================================
// Gemini API list prices for the Gemini models an Antigravity (agy) chat runs.
//
// Bridge signs agy in with a Google account, so these tokens are billed by the
// account's plan, not per token. The dashboard and the chat show the price only
// as an "API equivalent": what the same tokens would cost on the Gemini API. A
// model missing here has NO price: callers show its tokens without $, never a
// guess and never another provider's rate.
//
// Source: https://aistudio.google.com/docs/pricing (ai.google.dev/gemini-api/
// docs/pricing redirects there), Paid tier, Standard, USD per 1M tokens, read
// 2026-12-02; the page carries no update date. Gemini 4 models list no
// long-context tier and only implicit caching (no cache write or storage
// price), so cache writes bill as input. Output includes thinking tokens.
// Orchestrator models agy offers (gemini-pro-orchestrator*) are not on the page.
// Shared by the server (dashboard) and the webview (chat cost bar).
// ============================================================================

import type { EngineTokens } from './openai-pricing.js'

export const GEMINI_PRICES_SOURCE = 'https://aistudio.google.com/docs/pricing'
export const GEMINI_PRICES_AS_OF = '2026-12-02'

export interface GeminiRate {
  input: number
  cachedInput: number
  output: number
}

const RATES: Record<string, GeminiRate> = {
  'gemini-4-carbon': { input: 4, cachedInput: 0.2, output: 20 },
  'gemini-4-argon': { input: 4, cachedInput: 0.2, output: 20 },
  'gemini-4-neon': { input: 3, cachedInput: 0.15, output: 15 },
  'gemini-4-hydrogen': { input: 1.5, cachedInput: 0.075, output: 7.5 },
}

// agy names a model's thinking level as a suffix of its id (`agy models`:
// gemini-4-carbon-medium); the level is not a different price.
const LEVEL_SUFFIX = /-(?:minimal|low|medium|high|xhigh)$/

/** List price of a Gemini model id (`google/` prefix, case and agy's level
 *  suffix ignored), or null. */
export function geminiRateFor(model: string | null | undefined): GeminiRate | null {
  const id = (model ?? '')
    .trim()
    .toLowerCase()
    .replace(/^google\//, '')
    .replace(LEVEL_SUFFIX, '')
  return Object.prototype.hasOwnProperty.call(RATES, id) ? RATES[id]! : null
}

/** API-equivalent USD of tokens at Gemini list prices, or null when the model
 *  has no published price. */
export function geminiCost(model: string | null | undefined, t: EngineTokens): number | null {
  const r = geminiRateFor(model)
  if (!r) return null
  return ((t.input + t.cacheWrite) * r.input + t.cacheRead * r.cachedInput + t.output * r.output) / 1_000_000
}
