import { asUserRecord, conversationRecordKind } from '@kamin/bridge-contracts/conversation-records'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { LogItem } from './log-read'
import { isSwitchEntry } from './switch-record'

/** A row as a turn of the conversation. Claude Code keeps what a person says
 *  while it works as an attachment, at the place where the model read it: here
 *  it is the user row it stands for. Every other row is returned as it is. */
export function asTurnEntry(e: JsonlEntry): JsonlEntry {
  return e.type === 'attachment' && conversationRecordKind(e) === 'human' ? (asUserRecord(e) as JsonlEntry) : e
}

/** Entries that carry conversation: user/assistant turns of the main chain.
 *  Rows of a journal go through `asTurnEntry` first. */
export function isTurnEntry(e: JsonlEntry): boolean {
  return (e.type === 'user' || e.type === 'assistant') && !e.isSidechain
}

/** Whether the items hold anything a native session has to learn. */
export function hasTurns(items: readonly LogItem[]): boolean {
  return items.some(({ entry }) => isTurnEntry(asTurnEntry(entry)) || isSwitchEntry(entry))
}
