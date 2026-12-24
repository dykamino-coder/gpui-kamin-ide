// ============================================================================
// Anthropic's published API rates and the one money formula over them. The
// chat cost bar (webview session-cost.ts, from raw `usage` blocks) and the
// dashboard spend views (server engine-spend.ts, from aggregated rows) both
// price Claude usage here: they differ only in how they derive the inputs
// (a raw usage block knows its prompt size and speed; an aggregated row
// carries a long-prompt flag and no speed).
// ============================================================================

/** Anthropic's base rates of a model per 1M tokens. */
export interface AnthropicBaseRate {
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
}

/** A model's rates per 1M tokens. */
export interface AnthropicRate extends AnthropicBaseRate {
  /** Long-prompt rate: applies to the WHOLE request once its prompt (input +
   *  cache read + cache write) exceeds `tokens` (Haiku 5.5: 100K). */
  above?: { tokens: number; tier: AnthropicBaseRate }
  /** Fast-mode multiplier for every component on a turn the API reports as
   *  `speed: 'fast'` (CLI 2.1.322 bills Fable 5.2 and Opus 5.5 fast turns at
   *  exactly 2× the standard rates). */
  fast?: number
}

const TIER_3_15: AnthropicRate = { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 }
const TIER_2_10: AnthropicRate = { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 }
const TIER_15_75: AnthropicRate = { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 }
const TIER_5_25: AnthropicRate = { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 }
const TIER_OPUS_5: AnthropicRate = { ...TIER_5_25, fast: 2 }
const TIER_4_20: AnthropicRate = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2, fast: 2 }
const TIER_FABLE_5_1: AnthropicRate = { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 }
const TIER_FABLE_5_2: AnthropicRate = { input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2, fast: 2 }
const TIER_HAIKU: AnthropicRate = { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
// Haiku 5.5 (platform.claude.com pricing): $0.10/$0.50 up to a 100K-token
// prompt, $0.50/$2.50 above; cache reads $0.01/$0.05. Cache writes follow the
// usual 1.25× input rate.
const TIER_HAIKU_5_5: AnthropicRate = {
  input: 0.1,
  output: 0.5,
  cacheWrite: 0.125,
  cacheRead: 0.01,
  above: { tokens: 100_000, tier: { input: 0.5, output: 2.5, cacheWrite: 0.625, cacheRead: 0.05 } },
}

/** The rates of a model id. Falls back to the Sonnet rate when nothing
 *  matches: an unknown model's estimate stays within an order of magnitude
 *  rather than silently $0. */
export function anthropicRate(modelId: string | undefined | null): AnthropicRate {
  const m = (modelId || '').toLowerCase()
  if (m.includes('haiku-5')) return TIER_HAIKU_5_5
  if (m.includes('haiku')) return TIER_HAIKU
  if (m.includes('fable-5-2')) return TIER_FABLE_5_2
  if (m.includes('fable-5-1')) return TIER_FABLE_5_1
  if (/opus-5-[56]/.test(m)) return TIER_4_20
  // Opus 5 and legacy 4.5+ use the previous rate.
  if (m.includes('opus-5')) return TIER_OPUS_5
  if (m.includes('opus-4')) {
    // 4.x only prices OLD logs (no longer offered): Opus 4.5+ is the cheap
    // tier, 4.0/4.1 the expensive one.
    if (m.includes('opus-4-5') || m.includes('opus-4-6') || m.includes('opus-4-7') || m.includes('opus-4-8'))
      return TIER_5_25
    return TIER_15_75
  }
  if (/sonnet-5-[56]/.test(m)) return { ...TIER_2_10, cacheRead: 0.1 }
  if (m.includes('sonnet-5')) return TIER_2_10
  return TIER_3_15
}

/** Normalized token counts of one request or an aggregate of them. */
export interface AnthropicTokens {
  input: number
  output: number
  cacheRead: number
  /** Every cache write, the 1-hour ones included. */
  cacheWrite: number
  /** The 1-hour cache writes among `cacheWrite` (billed at 2× input). */
  cacheWrite1h?: number
}

/** USD of `tokens` at `rate`. `longPrompt`: the request(s) went past the
 *  model's long-prompt threshold (its `above` tier applies); `fast`: fast-mode
 *  turns (the model's `fast` multiplier applies). */
export function anthropicCost(
  rate: AnthropicRate,
  tokens: AnthropicTokens,
  flags: { longPrompt?: boolean; fast?: boolean } = {},
): number {
  const tier = flags.longPrompt && rate.above ? rate.above.tier : rate
  const hourWrite = Math.max(0, Math.min(tokens.cacheWrite, tokens.cacheWrite1h ?? 0))
  const speed = flags.fast ? (rate.fast ?? 1) : 1
  return (
    (speed *
      (tokens.input * tier.input +
        tokens.output * tier.output +
        tokens.cacheWrite * tier.cacheWrite +
        hourWrite * (2 * tier.input - tier.cacheWrite) +
        tokens.cacheRead * tier.cacheRead)) /
    1_000_000
  )
}

/** Compatibility name used by raw session usage estimates. */
export type CostTier = AnthropicRate

export interface UsageBlock {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
  /** `'fast'` on fast-mode turns; absent or `null` at standard speed. */
  speed?: string | null
}

export function costForUsage(usage: UsageBlock, base: CostTier): number {
  const tokens = {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    cacheWrite1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
  }
  // A raw usage block knows its own prompt size and speed.
  const longPrompt = !!base.above && tokens.input + tokens.cacheRead + tokens.cacheWrite > base.above.tokens
  return anthropicCost(base, tokens, { longPrompt, fast: usage.speed === 'fast' })
}
