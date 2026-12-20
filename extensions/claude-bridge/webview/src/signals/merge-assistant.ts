import type { JsonlEntryData } from '../types/jsonl'
import { contentWithThinkingDuration } from '../components/jsonl-viewer/thinking-duration'
import * as parts from '@kamin/bridge-client/session/assistant-parts'

// A CLI message is persisted as one UUID-bearing row per content block. The
// client library joins them (the same assembler answers BridgeSession.ask());
// the chat view adds only its display of each block: the thinking duration.

export function mergeAssistantEntry(target: JsonlEntryData, incoming: JsonlEntryData): JsonlEntryData {
  return parts.mergeAssistantEntry(target, incoming, contentWithThinkingDuration)
}

/** Snapshot/segment loads need the same canonical folding as append/pages. */
export function foldAssistantEntries(entries: JsonlEntryData[]): JsonlEntryData[] {
  return parts.foldAssistantEntries(entries, contentWithThinkingDuration)
}

export function foldAssistantParts(list: JsonlEntryData[]): JsonlEntryData {
  return parts.foldAssistantParts(list, contentWithThinkingDuration)
}
