// A tab can show an earlier part of its chat. What the current conversation
// gets meanwhile is held here and shown when the reader comes back.
import { signal } from '@preact/signals'
import { PendingHistory } from '@kamin/bridge-client/transcript'
import type { HistoryRange } from '@kamin/bridge-contracts/history-range'
import type { JsonlEntryData } from '../types/jsonl'
import { heldRows } from './jsonl-store'
import { oweRefill, STORE_WINDOW } from './jsonl-window'

const MAX_STREAMS = 100

/** The current conversation of a tab that shows an archived part. */
export class HeldConversation {
  private readonly arrived = new PendingHistory<JsonlEntryData>(STORE_WINDOW)
  /** The latest snapshot of each answer that streams, by message id. */
  readonly streams = new Map<string, JsonlEntryData>()

  constructor(
    private readonly tabId: string,
    /** The window as the reader left it. */
    readonly window: readonly JsonlEntryData[],
  ) {}

  append(entries: readonly JsonlEntryData[]): void {
    if (this.arrived.append(entries)) oweRefill(this.tabId)
  }

  /** The rows that came since, in arrival order. */
  arrivedRows(): JsonlEntryData[] {
    return this.arrived.ordered()
  }

  stream(msgId: string, entry: JsonlEntryData): void {
    this.streams.set(msgId, entry)
    if (this.streams.size > MAX_STREAMS) this.streams.delete(this.streams.keys().next().value!)
  }
}

// Readers track transitions; the hot ingest path asks for the held conversation.
const ranges = signal<ReadonlyMap<string, HistoryRange>>(new Map())
const held = new Map<string, HeldConversation>()

export const archivedRange = (tabId: string) => ranges.value.get(tabId)
export const archivedViewTs = (tabId: string) => archivedRange(tabId)?.fromTs

/** The conversation held back while the tab shows an archived part, if it does. */
export const heldConversation = (tabId: string) => held.get(tabId)

export function openArchive(tabId: string, range: HistoryRange): void {
  if (!held.has(tabId)) held.set(tabId, new HeldConversation(tabId, heldRows(tabId)))
  ranges.value = new Map(ranges.peek()).set(tabId, range)
}

/** Ends the archived view and hands over what was held meanwhile. */
export function closeArchive(tabId: string): HeldConversation | undefined {
  const conversation = held.get(tabId)
  if (!conversation) return
  held.delete(tabId)
  const next = new Map(ranges.peek())
  next.delete(tabId)
  ranges.value = next
  return conversation
}
