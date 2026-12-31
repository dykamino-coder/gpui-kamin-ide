// What one transcript entry adds to the handoff text.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import {
  formatSwitchNotice,
  isSwitchEntry,
  resolveAssistantAuthor,
  type AgentIdentity,
} from '../conversation/switch-record'
import { compactionSummary, formatCompaction } from '../conversation/compaction-notice'
import { asTurnEntry, isCompactBoundary } from '../conversation/turn-entries'
import { withoutContextBlocks } from './context-block'
import { resultText, type HandoffTurn } from './handoff-turn'

export const HANDOFF_TOOL_PREVIEW_CHARS = 400 // As long as the Bridge Console shows them.

function flat(text: string): string {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f\x9b]/g, '').trim()
}

function preview(text: string, limit = HANDOFF_TOOL_PREVIEW_CHARS): string {
  const t = flat(text).replace(/\s+/g, ' ')
  return t.length > limit ? `${t.slice(0, limit)}… (${t.length} chars)` : t
}

// An answer can repeat its prompt with the hidden block: never carry it on.
function ownText(text: string): string {
  return flat(withoutContextBlocks(text))
}

/** The turn pieces one transcript entry contributes, in order. Side chains
 *  (sub-agents), CLI meta lines, thinking and Bridge's own hidden context
 *  blocks are left out; switch markers and compactions become system turns; assistant turns
 *  carry authoring engine/model; tool calls and results are previews. */
export function entryPieces(
  row: JsonlEntry,
  toolNames: Map<string, string>,
  tracked: AgentIdentity | null,
): HandoffTurn[] {
  const e = asTurnEntry(row)
  if (isSwitchEntry(e)) {
    return [{ role: 'system', text: formatSwitchNotice(e, tracked) }]
  }
  // A provider that exports no summary leaves only this boundary in the
  // delta. Other providers supply a summary row of their own.
  if (compactionSummary(e) || (isCompactBoundary(e) && e.compactMetadata?.contextExport === 'unavailable'))
    return [{ role: 'system', text: formatCompaction(e, tracked) }]
  if (e.isSidechain || e.isMeta || e.isCompactSummary || (e.type !== 'user' && e.type !== 'assistant')) return []
  const content = e.message?.content
  if (content === undefined) return []
  const author = e.type === 'assistant' ? resolveAssistantAuthor(e, tracked).label : undefined
  if (typeof content === 'string') return [{ role: e.type, text: ownText(content), ...(author ? { author } : {}) }]
  const out: HandoffTurn[] = []
  for (const block of content) {
    if (block.type === 'text') out.push({ role: e.type, text: ownText(block.text), ...(author ? { author } : {}) })
    else if (block.type === 'tool_use') {
      if (block.id) toolNames.set(block.id, block.name)
      const toolAuthor = author ?? resolveAssistantAuthor(e, tracked).label
      out.push({
        role: 'assistant',
        text: `[tool ${block.name}] ${preview(JSON.stringify(block.input ?? {}))}`,
        author: toolAuthor,
      })
    } else if (block.type === 'tool_result') {
      const name = toolNames.get(block.tool_use_id) ?? 'tool'
      const toolAuthor = author ?? resolveAssistantAuthor(e, tracked).label
      out.push({
        role: 'assistant',
        text: `[${name} result] ${preview(resultText(block.content))}`,
        author: toolAuthor,
      })
    }
  }
  return out
}
