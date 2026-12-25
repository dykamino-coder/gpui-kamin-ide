// "Compacting conversation…" state of each chat, the way the CLI TUI shows a
// compaction. What starts, moves and ends it is the library's (compaction-progress.ts).
import { signal } from '@preact/signals'
import { compactionAfter, endsCompaction, type RunningCompaction } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../types/jsonl'

/** Each compacting chat. */
export const compactingTabs = signal<ReadonlyMap<string, RunningCompaction>>(new Map())

function set(tabId: string, running: RunningCompaction | undefined): void {
  if (compactingTabs.peek().get(tabId) === running) return
  const next = new Map(compactingTabs.peek())
  if (running) next.set(tabId, running)
  else next.delete(tabId)
  compactingTabs.value = next
}

/** Consume a compaction marker; false for every other streaming entry. */
export function noteCompactionStream(tabId: string, entry: JsonlEntryData): boolean {
  if (!entry.__compaction) return false
  set(tabId, compactionAfter(compactingTabs.peek().get(tabId), entry))
  return true
}

/** Canonical rows: the compaction result ends the state. */
export function noteCompactionRows(tabId: string, entries: readonly JsonlEntryData[]): void {
  if (compactingTabs.peek().has(tabId) && entries.some(endsCompaction)) set(tabId, undefined)
}

export function forgetCompaction(tabId: string): void {
  set(tabId, undefined)
}
