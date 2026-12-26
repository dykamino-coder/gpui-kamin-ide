import type { JsonlEntryData } from '../types/jsonl'

/** Clone synchronously: streaming deltas mutate the feed's blocks in place. */
export function switchTurnSnapshot(entries: readonly JsonlEntryData[]): { turnId: string; entries: JsonlEntryData[] } {
  let start = -1
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (entry.type === 'system' && entry.subtype === 'engine_switch' && !entry.isSidechain) {
      start = i
      break
    }
    const content = entry.message?.content
    if (entry.type === 'user' && !entry.isSidechain && !entry.isMeta &&
      !(Array.isArray(content) && content.some(block => block.type === 'tool_result'))) {
      start = i
      break
    }
  }
  const boundary = entries[start]
  const shown: JsonlEntryData[] = []
  for (let i = start + 1; i < entries.length; i++) {
    const { type, isSidechain, uuid, timestamp, message } = entries[i]!
    if (type !== 'assistant' || isSidechain || !message?.id) continue
    // Match readShown on the server. Tool inputs, images and thinking can dwarf the text.
    const content = typeof message.content === 'string' ? message.content :
      (message.content ?? []).flatMap(block => block.type === 'text' && block.text ? [block.text] : []).join('')
    if (content) shown.push({ type, uuid, timestamp, message: { role: 'assistant', id: message.id, content } })
  }
  return { turnId: boundary?.uuid ?? boundary?.submissionId ?? 'empty', entries: shown }
}
