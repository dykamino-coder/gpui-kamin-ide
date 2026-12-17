import { previewBlock } from '@kamin/bridge-contracts/chat-preview'
import type { JsonlEntryData } from '../types/jsonl'

// Local mirror pages and older hosts can still supply full results.
// Only the renderer owns this entry. Host fan-out keeps the original.
export function trimHeavyToolResults(entry: JsonlEntryData): JsonlEntryData {
  const blocks = entry.message?.content
  if (!Array.isArray(blocks)) return entry
  for (const block of blocks) {
    const preview = previewBlock(block)
    if (preview !== block) Object.assign(block, preview)
  }
  return entry
}
