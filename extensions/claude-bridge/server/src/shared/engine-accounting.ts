// ============================================================================
// Which transcript lines carry billable usage, for every engine.
//
// A Claude transcript bills on `assistant` lines: one API response is split
// over N lines that share message.id and repeat its usage. A codex transcript
// (Bridge's projection, codex/transcript.ts) writes each completed item —
// reasoning, text, tool call — as its own `assistant` line WITHOUT usage, and
// each model response's tokens as one `system/api_usage` line. Counting codex
// item lines as responses multiplied "assistant messages" and requests by the
// items per response. Every engine-aware consumer (DuckDB sweeper, live
// counters, project outline, the chat cost bar) classifies lines here.
// Lines without an `engine` field are Claude's: Claude CLI writes none, and a
// multi-engine conversation log keeps each copied line's own field.
// Shared by the server and the webview.
// ============================================================================

import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'

// Only a line WITHOUT `engine` is Claude's. Any other value — a registered
// engine, a newer server's engine, a typo — keeps its own name (non-string or
// blank: 'unknown') and never lands in Claude's usage or Anthropic pricing.
// Only Claude bills on `assistant` lines; every other engine's assistant lines
// are content and its usage comes from `system/api_usage` lines.
export type AccountingEngine = string

/** System subtype of a codex line with one model response's usage. */
export const ENGINE_USAGE_SUBTYPE = 'api_usage'

export interface EngineUsageBlock {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  reasoning_output_tokens?: number
}

interface Line {
  type?: unknown
  subtype?: unknown
  engine?: unknown
}

export function lineEngine(line: Line | null | undefined): AccountingEngine {
  if (line?.engine === undefined || line.engine === null) return 'claude'
  return typeof line.engine === 'string' && line.engine.trim() ? line.engine : 'unknown'
}

/** A non-Claude `system/api_usage` line: one model response with its tokens. */
export function isEngineUsageLine(line: Line | null | undefined): boolean {
  return line?.type === 'system' && line.subtype === ENGINE_USAGE_SUBTYPE && billsOnUsageLines(line)
}

/** The line's engine records usage on its own lines, not on assistant lines.
 *  An engine this code does not know is never billed as Claude. */
function billsOnUsageLines(line: Line): boolean {
  return capabilitiesOf(lineEngine(line))?.usageLines !== 'assistant'
}

/** Native cost observations. Legacy records contain increments; records with
 * costMode=cumulative contain the conversation total, folded by the projection. */
export const ENGINE_COST_SUBTYPE = 'engine_cost'

export function isServiceUsage(line: Line & { usageKind?: unknown }): boolean {
  return isEngineUsageLine(line) && line.usageKind === 'service'
}

/** A non-Claude `system/engine_cost` line with a finite, non-negative amount. */
export function engineCostOf(line: (Line & { costUsd?: unknown }) | null | undefined): number | null {
  if (line?.type !== 'system' || line.subtype !== ENGINE_COST_SUBTYPE || !billsOnUsageLines(line)) return null
  const usd = line.costUsd
  return typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 ? usd : null
}

/** System subtype of a line with an engine's own count of its context window
 *  (`contextTokens` of `contextWindow`): agy's status line context_window
 *  (used_percentage of context_window_size, what its /context shows and its
 *  auto-compaction compares), codex's token_count (last total_tokens of
 *  model_context_window, what its TUI shows). Not billing: the API usage of
 *  the same turn stays on its `api_usage` line. */
export const ENGINE_CONTEXT_SUBTYPE = 'engine_context'

/** What an engine says about its context window, the same fact for every
 *  engine adapter: the tokens it holds now (0 is a real reading) and the
 *  window they fill (null: the engine did not name it). No fact at all means
 *  the occupancy is unknown, never zero. */
export interface EngineContextFact {
  tokens: number
  window: number | null
}

export function engineContextFact(tokens: unknown, window: unknown): EngineContextFact | null {
  if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens < 0) return null
  return {
    tokens,
    window: typeof window === 'number' && Number.isSafeInteger(window) && window > 0 ? window : null,
  }
}

/** The fact a non-Claude `system/engine_context` line records. */
export function engineContextFactOf(
  line: (Line & { contextTokens?: unknown; contextWindow?: unknown }) | null | undefined,
): EngineContextFact | null {
  if (line?.type !== 'system' || line.subtype !== ENGINE_CONTEXT_SUBTYPE || !billsOnUsageLines(line)) return null
  return engineContextFact(line.contextTokens, line.contextWindow)
}

/** A non-Claude `system/engine_context` line's nonnegative token count. */
export function engineContextOf(line: (Line & { contextTokens?: unknown }) | null | undefined): number | null {
  return engineContextFactOf(line)?.tokens ?? null
}

/** A non-Claude item line (`assistant`, no usage): content only, never a response. */
export function isUsagelessItemLine(line: Line | null | undefined): boolean {
  return line?.type === 'assistant' && billsOnUsageLines(line)
}

/** Message id prefix of the assistant records Bridge writes into a Claude
 *  transcript (pty/claude-journal.ts): another engine's turns, given to a
 *  Claude session. No Claude API response; their usage is an estimate. */
export const BRIDGE_MESSAGE_ID_PREFIX = 'msg_bridge_'

/** Prompt id prefix of the user records Bridge writes into a Claude transcript
 *  (pty/claude-journal.ts): another engine's prompts, tool results, or switch
 *  notices. Keeps native visibility in Claude CLI (no `isMeta`) while letting
 *  the stats sweeper exclude them from Claude prompt billing and fallback
 *  titles even across split sweeper batches. */
export const BRIDGE_PROMPT_ID_PREFIX = 'prompt_bridge_'

/** A record Bridge wrote into a Claude transcript (assistant or user): never a
 *  native Claude prompt, tool result, or API response, so never Claude usage.
 *  Its turn is billed where it happened (the conversation's log, its engine). */
export function isBridgeRecord(
  line: { type?: unknown; promptId?: unknown; message?: unknown } | null | undefined,
): boolean {
  if (line?.type === 'assistant') {
    const id = (line.message as { id?: unknown } | undefined)?.id
    return typeof id === 'string' && id.startsWith(BRIDGE_MESSAGE_ID_PREFIX)
  }
  if (line?.type === 'user') {
    return typeof line.promptId === 'string' && line.promptId.startsWith(BRIDGE_PROMPT_ID_PREFIX)
  }
  return false
}
