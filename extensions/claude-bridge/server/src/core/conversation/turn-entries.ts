import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { LogItem } from './log-read'
import { isSwitchEntry } from './switch-record'

/** Entries that carry conversation: user/assistant turns of the main chain. */
export function isTurnEntry(e: JsonlEntry): boolean {
  return (e.type === 'user' || e.type === 'assistant') && !e.isSidechain
}

/** Whether the items hold anything a native session has to learn. */
export function hasTurns(items: readonly LogItem[]): boolean {
  return items.some((item) => isTurnEntry(item.entry) || isSwitchEntry(item.entry))
}
