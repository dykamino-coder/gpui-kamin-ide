// Anthropic rates shared by session estimates and dashboard rollups.
export interface CostTier {
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
  /** Long-prompt rate: applies to the WHOLE request once its prompt (input +
   *  cache read + cache write) exceeds `tokens` (Haiku 5.5: 100K). */
  above?: { tokens: number; tier: CostTier }
  /** Fast-mode multiplier for every component when the API reports
   *  `usage.speed === 'fast'` (CLI 2.1.322 bills Fable 5.2 and Opus 5.5 fast
   *  turns at exactly 2× the standard rates). */
  fast?: number
}

const TIER_3_15: CostTier = { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 }
const TIER_2_10: CostTier = { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 }
const TIER_15_75: CostTier = { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 }
const TIER_5_25: CostTier = { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 }
const TIER_4_20: CostTier = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2, fast: 2 }
const TIER_FABLE_5_1: CostTier = { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 }
const TIER_FABLE_5_2: CostTier = { input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2, fast: 2 }
const TIER_HAIKU: CostTier = { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
// Haiku 5.5 (platform.claude.com pricing): $0.10/$0.50 up to a 100K-token
// prompt, $0.50/$2.50 above; cache reads $0.01/$0.05. Cache writes follow the
// usual 1.25× input rate.
const TIER_HAIKU_5_5: CostTier = {
  input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01,
  above: { tokens: 100_000, tier: { input: 0.5, output: 2.5, cacheWrite: 0.625, cacheRead: 0.05 } },
}

/** Infer pricing tier from a model identifier. Falls back to Sonnet rate
 *  when nothing matches — keeps the per-session cost estimate within an
 *  order of magnitude for unknown models rather than silently showing $0. */
export function anthropicRate(modelId: string | undefined | null): CostTier {
  const m = (modelId || '').toLowerCase()
  if (m.includes('haiku-5')) return TIER_HAIKU_5_5
  if (m.includes('haiku')) return TIER_HAIKU
  if (m.includes('fable-5-2')) return TIER_FABLE_5_2
  if (m.includes('fable-5-1')) return TIER_FABLE_5_1
  if (m.includes('opus-5-5')) return TIER_4_20
  // Opus 5 and legacy 4.5+ use the previous rate.
  if (m.includes('opus-5')) return TIER_5_25
  if (m.includes('opus-4-1') || m.includes('opus-4-0') || m.includes('opus-4')) {
    // Retained for historical logs: Opus 4.5+ uses the lower rate, 4.0/4.1 the higher one.
    if (m.includes('opus-4-5') || m.includes('opus-4-6') || m.includes('opus-4-7') || m.includes('opus-4-8')) return TIER_5_25
    return TIER_15_75
  }
  if (m.includes('sonnet-5-5')) return { ...TIER_2_10, cacheRead: 0.1 }
  if (m.includes('sonnet-5')) return TIER_2_10
  return TIER_3_15
}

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
  const inTok = usage.input_tokens ?? 0
  const outTok = usage.output_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  const tier = base.above && inTok + cacheRead + cacheWrite > base.above.tokens ? base.above.tier : base
  const hourWrite = Math.max(0, Math.min(cacheWrite, usage.cache_creation?.ephemeral_1h_input_tokens ?? 0))
  const speed = usage.speed === 'fast' ? (base.fast ?? 1) : 1
  return speed * anthropicCost(tier, {
    input: inTok, output: outTok, cacheRead, cacheWrite, cacheWrite1h: hourWrite,
  })
}

export interface AnthropicTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cacheWrite1h?: number
}

/** USD at the selected rate. Callers select request/rollup tiers and speed. */
export function anthropicCost(rate: CostTier, tokens: AnthropicTokens, multiplier = 1): number {
  return (
    (tokens.input * rate.input * multiplier +
      tokens.output * rate.output * multiplier +
      tokens.cacheRead * rate.cacheRead * multiplier +
      tokens.cacheWrite * rate.cacheWrite * multiplier +
      (tokens.cacheWrite1h ?? 0) * (2 * rate.input - rate.cacheWrite) * multiplier) / 1_000_000
  )
}
