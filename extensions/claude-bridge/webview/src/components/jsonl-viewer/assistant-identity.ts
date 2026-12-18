import { signal, type Signal } from '@preact/signals'
import { conversationRecordKind } from '@kamin/bridge-contracts/conversation-records'
import type { JsonlEntryData } from '../../types/jsonl'

// Weak keys retain identity across render-window changes without modifying
// transcript records. Signals update an already mounted caption on prepend.
const continued = new WeakMap<JsonlEntryData, Signal<boolean>>()

export function assistantContinued(row: JsonlEntryData): Signal<boolean> {
  let value = continued.get(row)
  if (!value) { value = signal(false); continued.set(row, value) }
  return value
}

export function copyAssistantIdentity(from: JsonlEntryData, to: JsonlEntryData): void {
  if (from !== to) assistantContinued(to).value = assistantContinued(from).peek()
}

export function stampAssistantIdentity(rows: readonly JsonlEntryData[]): void {
  let previous: string | undefined
  for (const row of rows) {
    const kind = conversationRecordKind(row)
    if (kind === 'human') previous = undefined
    if (kind !== 'assistant') continue
    const model = row.model ?? row.message?.model
    const engine = row.engine ?? (model?.startsWith('gpt-') || model?.startsWith('codex-') ? 'codex'
      : model?.startsWith('gemini-') ? 'antigravity' : 'claude')
    assistantContinued(row).value = previous === engine
    previous = engine
  }
}
