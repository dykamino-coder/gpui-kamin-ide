import { stripMcpPrefix } from '../../../webview/shared/mcp-tool-name'
import { cacheReorderIfNeeded } from '@kamin/bridge-client'

interface Row {
  type?: string
  _pos?: number
  _ord?: number
  message?: { content?: unknown }
}

/** Limit calls, not rows. One row can mix several tools, and results can be
 * interleaved or absent for calls that are still running. */
export function recentToolUsage(
  entries: readonly Row[], name: string, limit: number,
  order: readonly number[] | null = cacheReorderIfNeeded(entries) ?? null,
): Row[] {
  if (!name || !Number.isSafeInteger(limit) || limit <= 0) return []
  const selected = new Set<unknown>()
  const ids = new Set<string>()
  let start = entries.length
  for (let i = entries.length - 1; i >= 0 && selected.size < limit; i--) {
    const row = entries[order?.[i] ?? i]!
    if (row.type !== 'assistant') continue
    const content = row.message?.content
    if (!Array.isArray(content)) continue
    for (let j = content.length - 1; j >= 0 && selected.size < limit; j--) {
      const block = content[j]
      if (block?.type !== 'tool_use' || typeof block.name !== 'string' || stripMcpPrefix(block.name) !== name) continue
      if (block.id && ids.has(block.id)) continue
      if (block.id) ids.add(block.id)
      selected.add(block)
      start = i
    }
  }
  const out: Row[] = []
  for (let i = start; i < entries.length; i++) {
    const row = entries[order?.[i] ?? i]!
    const content = row.message?.content
    if (!Array.isArray(content)) continue
    const kept = row.type === 'assistant'
      ? content.filter(block => selected.has(block))
      : row.type === 'user'
        ? content.filter(block => block?.type === 'tool_result' && ids.has(block.tool_use_id))
        : []
    if (kept.length) out.push(kept.length === content.length ? row : { ...row, message: { ...row.message, content: kept } })
  }
  return out
}
