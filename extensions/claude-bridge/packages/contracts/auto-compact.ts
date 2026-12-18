// Bridge's auto-compaction policy: one source for every engine's setting and
// for the context meter in the chat (`autoCompactAt` in `session:usage`):
// compact at 500,000 tokens of a 600,000-token session window, or at each
// engine's own clamp on a model whose window is smaller.

/** Bridge's output allowance below a model's window, not an invented model window. */
export const NATIVE_OUTPUT_RESERVE_TOKENS = 20_000

/** Token count every engine compacts at when the model's window allows. */
export const AUTO_COMPACT_TARGET_TOKENS = 500_000
/** Window the Claude CLI compacts against (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`). */
export const AUTO_COMPACT_WINDOW_TOKENS = 600_000
/** Share of that window at which the Claude CLI compacts
 *  (`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`). The CLI reads it with parseFloat, so a
 *  fraction is honoured: 86.2069 % of 580,000 (600k less the 20k reserve) is
 *  500,000.02, floored to exactly 500,000. */
export const AUTO_COMPACT_PCT = '86.2069'

/** CLI env that applies the policy. */
export function autoCompactEnv(): Record<string, string> {
  return {
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: `${AUTO_COMPACT_WINDOW_TOKENS / 1000}k`,
    CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: AUTO_COMPACT_PCT,
  }
}

/** Output tokens the CLI keeps free below the window before applying the percentage. */
export const CLI_OUTPUT_RESERVE_TOKENS = NATIVE_OUTPUT_RESERVE_TOKENS
/** Minimum distance the CLI keeps between the threshold and the reserved window. */
export const CLI_COMPACT_BUFFER_TOKENS = 13_000

/**
 * Token count at which the Claude CLI auto-compacts, mirroring Claude Code
 * 2.1.336: the override window is clamped to the model's real window, up to
 * 20k output tokens are reserved, and the threshold is min(floor(pct% of the
 * remainder), remainder - 13k). Antigravity takes the same count as its
 * absolute override. `modelWindow` is the status line's `context_window_size`;
 * unknown means the model window is not smaller than the override.
 */
export function autoCompactThreshold(modelWindow: number | null | undefined): number {
  const model =
    typeof modelWindow === 'number' && Number.isSafeInteger(modelWindow) && modelWindow > 0 ? modelWindow : Infinity
  const remainder = Math.min(model, AUTO_COMPACT_WINDOW_TOKENS) - CLI_OUTPUT_RESERVE_TOKENS
  const pct = parseFloat(AUTO_COMPACT_PCT)
  return Math.max(0, Math.min(Math.floor(remainder * (pct / 100)), remainder - CLI_COMPACT_BUFFER_TOKENS))
}

/**
 * Token count at which Codex auto-compacts with Bridge's
 * `model_auto_compact_token_limit` (codex-rs ModelInfo::auto_compact_token_limit):
 * the limit, capped at 90 % of the model's context window (`context_window`,
 * else `max_context_window`, from the catalog). Unknown window: the limit.
 */
export function codexAutoCompactThreshold(contextWindow: number | null | undefined): number {
  if (typeof contextWindow !== 'number' || !Number.isSafeInteger(contextWindow) || contextWindow <= 0)
    return AUTO_COMPACT_TARGET_TOKENS
  return Math.min(AUTO_COMPACT_TARGET_TOKENS, Math.floor((contextWindow * 9) / 10))
}
