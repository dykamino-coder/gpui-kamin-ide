import { AGENT_RETENTION, agentReplayFloor, compareAgentRows } from '../session/agent-retention.js'
import { EntryKeyIndex } from '../session/entry-key-index.js'
import type { SentRecord } from '../session/sent-record.js'
import { byteLength } from './transcript-storage.js'

// Subagent transcripts the host keeps for a renderer reload. Every resync
// replays them, and a long session runs many subagents, so the cache holds each
// record once, keeps at most `maxPerSlot` records per agent, at most `maxSlots`
// agents and at most `maxRecords` records in all. Past a bound the agent heard
// from least recently goes first; the server still has every transcript.

export interface SubagentSlot {
  agentName: string
  agentId?: string | undefined
  entries: SentRecord[]
}

export interface SubagentCacheLimits {
  maxSlots: number
  maxRecords: number
  maxPerSlot: number
  slotBytes?: number
  totalBytes?: number
}

export const SUBAGENT_CACHE_LIMITS: SubagentCacheLimits = {
  maxSlots: AGENT_RETENTION.slots,
  maxPerSlot: AGENT_RETENTION.entries,
  maxRecords: AGENT_RETENTION.entries * AGENT_RETENTION.slots,
  slotBytes: AGENT_RETENTION.slotBytes,
  totalBytes: AGENT_RETENTION.totalBytes,
}

export class SubagentCache implements Iterable<[string, SubagentSlot]> {
  // Map order is recency: a slot is moved to the end when it hears records.
  private slots = new Map<string, { slot: SubagentSlot; index: EntryKeyIndex; sizes: number[]; bytes: number }>()
  private records = 0
  private bytes = 0

  constructor(private readonly limits: SubagentCacheLimits = SUBAGENT_CACHE_LIMITS) {}

  push(key: string, agentName: string, agentId: string | undefined, entries: readonly SentRecord[]): void {
    const limit = Math.min(this.limits.maxPerSlot, this.limits.maxRecords)
    if (limit <= 0 || this.limits.maxSlots <= 0 || !entries.length) return
    const existing = this.slots.get(key)
    const revision = entries[0]?._agentRev
    if (existing && revision && existing.slot.entries[0]?._agentRev !== revision) {
      this.slots.delete(key)
      this.records -= existing.slot.entries.length
      this.bytes -= existing.bytes
    }
    const held = this.slots.get(key) ?? { slot: { agentName, agentId, entries: [] }, index: new EntryKeyIndex(), sizes: [] as number[], bytes: 0 }
    const rows = held.slot.entries
    const before = rows.length
    const floor = agentReplayFloor(rows, limit)
    let last = rows[before - 1]
    let unordered = false
    const previous = held.bytes
    const total = this.limits.totalBytes ?? AGENT_RETENTION.totalBytes
    const budget = Math.min(total, this.limits.slotBytes ?? AGENT_RETENTION.slotBytes)
    // Charge only new rows. Keep sizes parallel to the records so eviction
    // never serializes retained messages a second time.
    const added = held.index.appendNew(rows, entries, Infinity, row => {
      if (typeof row?._pos === 'number' && row._pos < floor) return false
      const size = byteLength(JSON.stringify(row) ?? '')
      if (size > budget) return false
      if (compareAgentRows(last, row) > 0) unordered = true
      last = row
      held.sizes.push(size)
      held.bytes += size
      return true
    })
    if (!added.length) return
    // Only late pages need a merge. The key set is independent of row order.
    let lastNew = rows.length - 1
    if (unordered) {
      const ordered = rows.map((row, i) => ({ row, size: held.sizes[i]!, fresh: i >= before }))
      ordered.sort((a, b) => compareAgentRows(a.row, b.row))
      for (let i = 0; i < ordered.length; i++) {
        if (ordered[i]!.fresh) lastNew = i
        rows[i] = ordered[i]!.row
        held.sizes[i] = ordered[i]!.size
      }
    }
    let drop = 0
    while (held.bytes > budget || held.sizes.length - drop > limit) {
      held.bytes -= held.sizes[drop++]!
    }
    if (drop) {
      held.sizes.splice(0, drop)
      held.index.dropPrefix(held.slot.entries, drop)
    }
    if (lastNew < drop) return
    this.slots.delete(key)
    this.slots.set(key, held)
    this.bytes += held.bytes - previous
    this.records += held.slot.entries.length - before
    for (const [oldest, { slot, bytes }] of this.slots) {
      if (this.slots.size <= this.limits.maxSlots && this.records <= this.limits.maxRecords && this.bytes <= total) break
      if (oldest === key) break // never the agent that is speaking now
      this.slots.delete(oldest)
      this.records -= slot.entries.length
      this.bytes -= bytes
    }
  }

  /** Agents held now. */
  get size(): number {
    return this.slots.size
  }

  clear(): void {
    this.slots.clear()
    this.records = 0
    this.bytes = 0
  }

  *[Symbol.iterator](): IterableIterator<[string, SubagentSlot]> {
    for (const [key, { slot }] of this.slots) yield [key, slot]
  }
}
