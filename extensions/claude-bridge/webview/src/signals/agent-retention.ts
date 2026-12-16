import { AGENT_RETENTION, compareAgentRows } from '@kamin/bridge-client/session/agent-retention'
import type { SubagentTileState } from './agents'

// Recent reader cache only. Full JSONL stays authoritative on the server and
// can be downloaded on demand; eviction must not imply transcript deletion.
export { AGENT_RETENTION }
const sizes = new WeakMap<object, number>()
const encoder = new TextEncoder()
function size(entry: unknown): number {
  if (entry && typeof entry === 'object') {
    const cached = sizes.get(entry)
    if (cached !== undefined) return cached
    const bytes = encoder.encode(JSON.stringify(entry)).length
    sizes.set(entry, bytes)
    return bytes
  }
  return encoder.encode(JSON.stringify(entry)).length
}

export function boundAgentTranscript(state: SubagentTileState): void {
  // File offsets when available, otherwise canonical timestamps. Sorting the
  // bounded merge prevents a replay of evicted older UUIDs displacing live tail.
  state.entries.sort(compareAgentRows)
  const offsets = new Set<number>()
  const unique = new Set<string>()
  const retained: any[] = []
  let bytes = 0
  for (let i = state.entries.length - 1; i >= 0; i--) {
    const entry = state.entries[i]
    if (retained.length >= AGENT_RETENTION.entries) break
    if (entry.uuid ? unique.has(entry.uuid) : offsets.has(entry._pos)) continue
    const entryBytes = size(entry)
    if (entryBytes > AGENT_RETENTION.slotBytes) continue // available in full export
    if (bytes + entryBytes > AGENT_RETENTION.slotBytes) break
    if (!entry.uuid && typeof entry._pos === 'number') offsets.add(entry._pos)
    retained.push(entry)
    bytes += entryBytes
    if (entry.uuid) unique.add(entry.uuid)
  }
  state.entries = retained.reverse()
  state.seenOffsets = offsets
  state.seen = unique
  state.retainedBytes = bytes
  state.touchedAt = ++touchSequence
}
let touchSequence = 0

/** Alias keys refer to the same slot; evict the entire slot, not one alias. */
export function boundAgentSlots(map: Map<string, SubagentTileState>): Map<string, SubagentTileState> {
  const states = [...new Set(map.values())].sort((a, b) => (b.touchedAt ?? 0) - (a.touchedAt ?? 0))
  const keep = new Set<SubagentTileState>()
  let bytes = 0
  for (const state of states) {
    const next = bytes + (state.retainedBytes ?? 0)
    if (keep.size >= AGENT_RETENTION.slots || next > AGENT_RETENTION.totalBytes) continue
    bytes = next
    keep.add(state)
  }
  return new Map([...map].filter(([, state]) => keep.has(state)))
}
