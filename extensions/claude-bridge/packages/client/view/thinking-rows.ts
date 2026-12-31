import type { ChatRow } from './chat-row.js'
import { contentWithThinkingDuration } from './thinking-duration.js'

const splitRows = new WeakMap<ChatRow, ChatRow[]>()

/** Live prose can update in place. A step changes the structure of the tape. */
export function hasStreamSteps(row: ChatRow): boolean {
  const content = row.message?.content
  return row.type === 'assistant' && Array.isArray(content) &&
    content.some(b => b.type === 'thinking' || b.type === 'redacted_thinking' || b.type === 'tool_use')
}

/** Partition after visibility/chain filtering: prose stays in the tape, while
 * reasoning and calls fold independently, in their original order. Render-only
 * keys never change the journal or its chain membership. */
export function separateThinkingRows(entries: ChatRow[]): ChatRow[] {
  let changed = false
  const out = entries.flatMap(entry => {
    const parts = assistantParts(entry)
    if (!parts) return entry
    changed = true
    return parts
  })
  return changed ? out : entries
}

// Each visible block has its own caption and actions from the start.
// Waiting for the journal to split prose would insert them above later text.
export function assistantParts(entry: ChatRow, renewedFrom?: ChatRow): ChatRow[] | undefined {
  const content = entry.message?.content
  if (entry.type !== 'assistant' || !Array.isArray(content) || content.length < 2) return
  let rows = splitRows.get(entry)
  if (!rows) {
    // Only a delta flush preserves the metadata and block order. A fresh
    // snapshot (including a different active block) always starts over.
    const previous = renewedFrom && splitRows.get(renewedFrom)
    if (renewedFrom && !previous) return // the row has never been displayed
    const sources = entry.__assistantParts?.flatMap(part => contentWithThinkingDuration(part).map(() => part))
    rows = contentWithThinkingDuration(entry).map((block, index): ChatRow => {
      const source = sources?.[index] ?? entry
      const liveText = entry.__streaming && block.type === 'text'
      const prior = previous?.[index]
      const old = prior?.message?.content
      if (liveText && prior && Array.isArray(old) && old[0]?.text === block.text) return prior
      const part: ChatRow = {
        ...entry, uuid: `${entry.message?.id ?? entry.uuid}:part-${index}`,
        timestamp: source.timestamp, __assistantParts: undefined,
        __streamingActiveBlock: entry.__streamingActiveBlock === index ? 0 : undefined,
        message: {
          ...entry.message!,
          // The stream appends in place. Keep the text this part actually drew.
          content: [liveText ? { ...block } : block],
        },
      }
      return block.type === 'tool_use'
        ? { type: 'tool_group', uuid: `tool-group-${part.uuid}`, timestamp: part.timestamp, _groupEntries: [part] }
        : part
    })
    splitRows.set(entry, rows)
  }
  return rows
}
