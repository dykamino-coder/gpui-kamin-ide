// What one scenario run of the tool schema A/B cost, read from the chat's Bridge
// journal (GET /api/dashboard/sessions/:id/jsonl): the same projected format for
// Claude, Codex and Antigravity. Used by bench/tool-schema-scenarios.ts.
//
// - first request: the provider's usage of the first model request (input +
//   cache write + cache read), i.e. what the tool schemas and prompt cost before
//   the model said anything;
// - discovery steps: the engine's own schema lookups: Claude ToolSearch, Codex
//   tool_search, Antigravity reading a schema file under mcp/bridge/;
// - first tool: time from the first prompt to the first other tool call;
// - turn: time from the first prompt to the last model entry;
// - cost: the journal folded by the shared conversation cost (Claude's API cost
//   plus the other engines' priced shares).
import { ConversationCost, type CostEntry } from '@kamin/bridge-contracts/conversation-cost'
import type { PricingTable } from '@kamin/bridge-contracts/engine-pricing'

export interface ScenarioMetrics {
  firstRequestTokens: number | null
  discoveries: number
  toolCalls: string[]
  firstToolMs: number | null
  turnMs: number | null
  costUsd: number
}

type Line = Record<string, unknown>
type Block = { type?: unknown; name?: unknown; input?: unknown; text?: unknown }
type Usage = {
  input_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
}

const DISCOVERY_TOOLS = new Set(['ToolSearch', 'tool_search'])
const SCHEMA_FILE = /[\\/]mcp[\\/]bridge[\\/][^\\/]+\.json$/

function blocks(line: Line): Block[] {
  const content = (line.message as { content?: unknown } | undefined)?.content
  return Array.isArray(content) ? (content as Block[]) : []
}

function time(line: Line): number | null {
  const at = typeof line.timestamp === 'string' ? Date.parse(line.timestamp) : NaN
  return Number.isFinite(at) ? at : null
}

function isPrompt(line: Line): boolean {
  if (line.type !== 'user') return false
  const content = (line.message as { content?: unknown } | undefined)?.content
  if (typeof content === 'string') return content.trim().length > 0
  return blocks(line).some((block) => block.type === 'text') && !blocks(line).some((b) => b.type === 'tool_result')
}

function usageOf(line: Line): Usage | undefined {
  return (line.message as { usage?: Usage } | undefined)?.usage ?? (line.usage as Usage | undefined)
}

/** A tool call that only looks up a schema. */
export function isDiscovery(name: string, input: unknown): boolean {
  if (DISCOVERY_TOOLS.has(name)) return true
  if (!input || typeof input !== 'object') return false
  return Object.values(input as Record<string, unknown>).some(
    (value) => typeof value === 'string' && SCHEMA_FILE.test(value),
  )
}

export function scenarioMetrics(lines: readonly Line[], pricing: (engine: string) => PricingTable): ScenarioMetrics {
  const cost = new ConversationCost(pricing)
  let start: number | null = null
  let last: number | null = null
  let firstTool: number | null = null
  let firstRequestTokens: number | null = null
  let discoveries = 0
  const toolCalls: string[] = []
  for (const line of lines) {
    cost.accept(line as CostEntry)
    const at = time(line)
    if (start === null && isPrompt(line)) start = at
    if (start === null) continue
    const usage = usageOf(line)
    if (firstRequestTokens === null && usage && (line.type === 'assistant' || line.type === 'system'))
      firstRequestTokens =
        (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0)
    if (line.type !== 'assistant') continue
    if (at !== null) last = at
    for (const block of blocks(line)) {
      if (block.type !== 'tool_use' || typeof block.name !== 'string') continue
      toolCalls.push(block.name)
      if (isDiscovery(block.name, block.input)) discoveries++
      else if (firstTool === null && at !== null) firstTool = at
    }
  }
  const totals = cost.totals()
  return {
    firstRequestTokens,
    discoveries,
    toolCalls,
    firstToolMs: start !== null && firstTool !== null ? firstTool - start : null,
    turnMs: start !== null && last !== null ? last - start : null,
    costUsd: totals.cost + totals.engineCosts.reduce((sum, share) => sum + share.usd, 0),
  }
}
