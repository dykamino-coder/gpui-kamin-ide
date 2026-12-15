import type { JsonlEntryData } from '../types/jsonl'

/** A prompt the user typed: not meta, not a tool result, not a compact summary. */
export function isRealPrompt(e: JsonlEntryData): boolean {
  if (e.type !== 'user' || e.isMeta || e.isCompactSummary || e.isSidechain) return false
  const c = e.message?.content
  return !(Array.isArray(c) && c.length > 0 && c.every((b) => b?.type === 'tool_result'))
}
