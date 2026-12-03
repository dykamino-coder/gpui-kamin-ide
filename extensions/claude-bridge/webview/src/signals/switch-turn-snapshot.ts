import type { JsonlEntryData } from '../types/jsonl'

/** Clone synchronously: streaming deltas mutate the feed's blocks in place. */
export function switchTurnSnapshot(entries: readonly JsonlEntryData[]): { turnId: string; entries: JsonlEntryData[] } {
  let start = -1
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    const content = entry.message?.content
    if (entry.type === 'user' && !entry.isSidechain && !entry.isMeta &&
      !(Array.isArray(content) && content.some(block => block.type === 'tool_result'))) {
      start = i
      break
    }
  }
  const user = entries[start]
  return {
    turnId: user?.uuid ?? user?.submissionId ?? 'empty',
    entries: entries.slice(start + 1).filter(entry => entry.type === 'assistant' && !entry.isSidechain)
      .map(entry => ({ ...entry, message: entry.message ? { ...entry.message,
        content: typeof entry.message.content === 'string' ? entry.message.content : entry.message.content.map(block => ({ ...block })),
      } : undefined })),
  }
}
