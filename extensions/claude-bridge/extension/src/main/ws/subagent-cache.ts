import { EntryKeyIndex } from './entry-key-index'

// Subagent transcripts the host keeps for a renderer reload. Every resync
// replays them, and a long session runs many subagents, so the cache holds each
// record once, keeps at most `maxPerSlot` records per agent, at most `maxSlots`
// agents and at most `maxRecords` records in all. Past a bound the agent heard
// from least recently goes first; the server still has every transcript.

export interface SubagentSlot {
  agentName: string
  agentId?: string
  entries: any[]
}

export interface SubagentCacheLimits {
  maxSlots: number
  maxRecords: number
  maxPerSlot: number
}

export const SUBAGENT_CACHE_LIMITS: SubagentCacheLimits = { maxSlots: 64, maxRecords: 50_000, maxPerSlot: 5_000 }

export class SubagentCache implements Iterable<[string, SubagentSlot]> {
  // Map order is recency: a slot is moved to the end when it hears records.
  private slots = new Map<string, { slot: SubagentSlot; index: EntryKeyIndex }>()
  private records = 0

  constructor(private readonly limits: SubagentCacheLimits = SUBAGENT_CACHE_LIMITS) {}

  push(key: string, agentName: string, agentId: string | undefined, entries: readonly unknown[]): void {
    const held = this.slots.get(key) ?? { slot: { agentName, agentId, entries: [] }, index: new EntryKeyIndex() }
    this.slots.delete(key)
    this.slots.set(key, held)
    const before = held.slot.entries.length
    held.index.appendNew(held.slot.entries, entries as any[])
    const over = held.slot.entries.length - this.limits.maxPerSlot
    if (over > 0) held.slot.entries.splice(0, over)
    this.records += held.slot.entries.length - before
    for (const [oldest, { slot }] of this.slots) {
      if (this.slots.size <= this.limits.maxSlots && this.records <= this.limits.maxRecords) break
      if (oldest === key) break // never the agent that is speaking now
      this.slots.delete(oldest)
      this.records -= slot.entries.length
    }
  }

  /** Agents held now. */
  get size(): number {
    return this.slots.size
  }

  clear(): void {
    this.slots.clear()
    this.records = 0
  }

  *[Symbol.iterator](): IterableIterator<[string, SubagentSlot]> {
    for (const [key, { slot }] of this.slots) yield [key, slot]
  }
}
