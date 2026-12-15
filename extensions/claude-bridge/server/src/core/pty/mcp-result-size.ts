// What a gateway tool's tools/list entry tells the CLI about loading it and
// keeping its results, and the gateway's own cap on a result.
import { INTERACTIVE_TOOLS } from './interactive-tools'

// Claude CLI writes any MCP result longer than the tool's result size limit
// (50,000 characters by default in 2.1.322) to a tool-results file next to its
// transcript and hands the model a 2 KB preview. That file lives in this
// container; the model's Read runs on the client host and cannot open it, so
// the rest of the result is lost. Every tool in tools/list therefore declares
// `_meta["anthropic/maxResultSizeChars"]` at the CLI's 500K ceiling (see
// withResultSize), and results are truncated below that same ceiling here, so
// no result is ever spilled.
const MCP_PER_RESULT_CEILING = 500_000
// Reserve space for the [Output truncated…] marker so the notice itself
// never pushes us past the cap. Budget is generous — marker lines are ~400
// chars, 2 KB leaves headroom for tool-name formatting and future notes.
const TRUNCATION_NOTICE_RESERVE = 2_048
const DEFAULT_TRUNCATION_BUDGET = MCP_PER_RESULT_CEILING - TRUNCATION_NOTICE_RESERVE

/** A tools/list entry that lets the CLI keep results up to the ceiling inline.
 *  A tool that waits for the person (a question, a plan) is loaded up front:
 *  the model must see it on the first turn, not find it by search after first
 *  reaching for a native tool of that name. Claude Code reads
 *  `_meta["anthropic/alwaysLoad"]`; Codex gets the same tools from its
 *  interactive server without deferral (config-toml.ts) and Antigravity loads
 *  them eagerly (antigravity-eager-tools.ts). */
export function withResultSize<T extends object>(tool: T): T & { _meta: Record<string, unknown> } {
  const { _meta: meta, name } = tool as { _meta?: Record<string, unknown>; name?: unknown }
  const upfront = typeof name === 'string' && INTERACTIVE_TOOLS.has(name) ? { 'anthropic/alwaysLoad': true } : {}
  return { ...tool, _meta: { ...meta, ...upfront, 'anthropic/maxResultSizeChars': MCP_PER_RESULT_CEILING } }
}

export function truncateMcpResult(result: Record<string, unknown>, toolName: string): Record<string, unknown> {
  const content = result.content as Array<Record<string, unknown>> | undefined
  if (!Array.isArray(content)) return result

  // Honor `_meta["anthropic/maxResultSizeChars"]` opt-in (MCP 2.1.91+).
  // Falls back to default cap when absent or out of range.
  const meta = result._meta as Record<string, unknown> | undefined
  const metaCap = meta?.['anthropic/maxResultSizeChars']
  let budget = DEFAULT_TRUNCATION_BUDGET
  if (typeof metaCap === 'number' && Number.isFinite(metaCap) && metaCap > 0) {
    budget = Math.min(metaCap, MCP_PER_RESULT_CEILING) - TRUNCATION_NOTICE_RESERVE
  }
  let remaining = budget
  let truncated = false
  let droppedBytes = 0
  const newContent: Array<Record<string, unknown>> = []
  for (const block of content) {
    if (block.type !== 'text' || typeof block.text !== 'string') {
      newContent.push(block)
      continue
    }
    const text = block.text as string
    if (text.length <= remaining) {
      newContent.push(block)
      remaining -= text.length
      continue
    }
    if (remaining > 0) {
      newContent.push({ ...block, text: text.slice(0, remaining) })
      droppedBytes += text.length - remaining
      remaining = 0
    } else {
      droppedBytes += text.length
    }
    truncated = true
  }
  if (truncated) {
    newContent.push({
      type: 'text',
      text: `\n\n[Output truncated by bridge — kept ${Math.round(budget / 1000)} KB, dropped ~${Math.ceil(droppedBytes / 1000)} KB. Tool: ${toolName}. This cap protects against Claude CLI spilling to a file the client can't read. Narrow the query (path, pattern, -C, head_limit / offset) to see more.]`,
    })
    return { ...result, content: newContent }
  }
  return result
}
