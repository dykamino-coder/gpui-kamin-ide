// The recent transcripts of a chat's agents: which records of an agent's file a
// reader keeps, and whose file a row of the panel opens. A cache only: the full
// file stays authoritative on the server and can be downloaded; eviction must
// not imply its deletion.
import { AGENT_RETENTION, agentReplayFloor, compareAgentRows } from '../../session/agent-retention.js'

export interface AgentTranscriptRecord {
  uuid?: string
  timestamp?: string
  /** Its place in the file. */
  _pos?: number
  /** The file it was read from: a replaced file has another one. */
  _agentRev?: string
  /** The Agent call that spawned the file's agent. */
  _toolUseId?: string
  [key: string]: unknown
}

export interface AgentTranscript {
  tabId?: string
  agentName?: string
  agentId?: string | undefined
  /** The Agent call that spawned it (the server stamps `_toolUseId` from the
   *  file's .meta.json): a running agent has no file id in the tree yet. */
  toolUseId?: string | undefined
  retainedBytes?: number
  touchedAt?: number
  entries: AgentTranscriptRecord[]
  /** The records already here: a replay repeats them on every resync. */
  seen?: Set<string>
  seenOffsets?: Set<number>
}

export type AgentTranscripts = Map<string, AgentTranscript>

const fileId = (id: string): string => id.replace(/^agent-/, '')
/** A mailbox address names a teammate, not its file. */
const isAddress = (id: string): boolean => id.includes('@')
/** Whether an agent's id names its file. */
export const isAgentFile = (agentId: string | undefined): agentId is string => !!agentId && !isAddress(agentId)
const isAgentCall = (id: string | undefined): boolean => !!id && /^toolu_[A-Za-z0-9_-]+$/.test(id)

export function agentTranscriptKey(tabId: string, name: string, agentId?: string): string {
  return JSON.stringify([tabId, agentId ? 'id' : 'name', agentId ? fileId(agentId) : name])
}

/** Adds a batch of one agent's file. Each file id owns one transcript of its
 *  tab; a same-name file never adopts another id's. Undefined when the batch
 *  brings nothing new. */
export function addAgentRecords(
  transcripts: AgentTranscripts,
  { tabId, agentName, agentId }: { tabId: string; agentName: string; agentId?: string | undefined },
  records: readonly AgentTranscriptRecord[],
): { transcripts: AgentTranscripts; transcript: AgentTranscript } | undefined {
  if (!records.length) return undefined
  const key = agentTranscriptKey(tabId, agentName, agentId)
  let transcript = transcripts.get(key)
  // One batch can contain the end of a replaced file and its successor.
  const revision = records[records.length - 1]?._agentRev
  if (revision) {
    let first = records.length - 1
    while (first > 0 && records[first - 1]?._agentRev === revision) first--
    if (first) records = records.slice(first)
    if (transcript?.entries[0]?._agentRev !== revision) transcript = undefined
  }
  const toolUseId = records.find((record) => typeof record?._toolUseId === 'string')?._toolUseId
  if (!transcript) {
    transcript = { tabId, agentName, agentId, toolUseId, entries: [...records] }
  } else {
    const fresh = unseen(transcript, records)
    if (!fresh.length && (!toolUseId || transcript.toolUseId === toolUseId)) return undefined
    if (toolUseId) transcript.toolUseId = toolUseId
    for (const record of fresh) transcript.entries.push(record)
  }
  boundAgentTranscript(transcript)
  return { transcripts: boundAgentTranscripts(new Map(transcripts).set(key, transcript)), transcript }
}

function unseen(transcript: AgentTranscript, records: readonly AgentTranscriptRecord[]): AgentTranscriptRecord[] {
  const seen = transcript.seen ?? (transcript.seen = new Set())
  const floor = agentReplayFloor(transcript.entries, AGENT_RETENTION.entries)
  const offsets = transcript.seenOffsets
  return records.filter((record) => {
    if (typeof record._pos === 'number' && (record._pos < floor || (!record.uuid && offsets?.has(record._pos)))) return false
    if (!record.uuid) return true
    if (seen.has(record.uuid)) return false
    seen.add(record.uuid)
    return true
  })
}

/** The transcript a row of the panel reads. A file or a spawn takes precedence
 *  over legacy name aliases. One cached sibling of the same type does not
 *  identify a running Agent call. */
export function findAgentTranscript(
  transcripts: AgentTranscripts,
  tabId: string,
  { name, agentType, agentId, call }: { name: string; agentType?: string | undefined; agentId?: string | undefined; call?: string | undefined },
): AgentTranscript | undefined {
  if (agentId) {
    const exact = transcripts.get(agentTranscriptKey(tabId, name, agentId))
    if (exact || !isAddress(agentId)) return exact
  }
  let alias: AgentTranscript | undefined
  let ambiguous = false
  for (const transcript of transcripts.values()) {
    if (transcript.tabId !== tabId) continue
    if (call && transcript.toolUseId === call) return transcript
    if (transcript.agentName !== name && (!agentType || transcript.agentName !== agentType)) continue
    if ((alias && alias !== transcript) || (call && transcript.toolUseId)) ambiguous = true
    alias = transcript
  }
  if (ambiguous || (isAgentCall(call) && !agentId)) return undefined
  return alias
}

/** The id the server exports an agent's whole file by: its own, or that of the
 *  transcript found for it. */
export function agentTranscriptFile(agentId: string | undefined, found?: AgentTranscript): string | undefined {
  return [agentId, found?.agentId].filter(isAgentFile).map(fileId)[0]
}

/** What to ask the server to stream: the file, or a running Agent call it
 *  resolves itself (through the file's .meta.json). */
export function agentTranscriptSelection(file: string | undefined, call: string): string | undefined {
  return file ?? (isAgentCall(call) ? call : undefined)
}

/** Whether a live record of `subagentId` belongs to the agent of this file. */
export const sameAgentFile = (subagentId: string, agentId: string): boolean => fileId(subagentId) === fileId(agentId)

const sizes = new WeakMap<object, number>()
const encoder = new TextEncoder()
function size(record: AgentTranscriptRecord): number {
  const cached = sizes.get(record)
  if (cached !== undefined) return cached
  const bytes = encoder.encode(JSON.stringify(record)).length
  sizes.set(record, bytes)
  return bytes
}

let touchSequence = 0
export function boundAgentTranscript(transcript: AgentTranscript): void {
  // File offsets when available, otherwise canonical timestamps. Sorting the
  // bounded merge prevents a replay of evicted older UUIDs displacing live tail.
  transcript.entries.sort(compareAgentRows)
  const offsets = new Set<number>()
  const unique = new Set<string>()
  const retained: AgentTranscriptRecord[] = []
  let bytes = 0
  for (let i = transcript.entries.length - 1; i >= 0; i--) {
    const record = transcript.entries[i]!
    if (retained.length >= AGENT_RETENTION.entries) break
    if (record.uuid ? unique.has(record.uuid) : typeof record._pos === 'number' && offsets.has(record._pos)) continue
    const recordBytes = size(record)
    if (recordBytes > AGENT_RETENTION.slotBytes) continue // available in full export
    if (bytes + recordBytes > AGENT_RETENTION.slotBytes) break
    if (!record.uuid && typeof record._pos === 'number') offsets.add(record._pos)
    retained.push(record)
    bytes += recordBytes
    if (record.uuid) unique.add(record.uuid)
  }
  transcript.entries = retained.reverse()
  transcript.seenOffsets = offsets
  transcript.seen = unique
  transcript.retainedBytes = bytes
  transcript.touchedAt = ++touchSequence
}

/** The most recently read transcripts within the budget. Alias keys refer to the
 *  same transcript; the whole of it is evicted, not one alias. */
export function boundAgentTranscripts(transcripts: AgentTranscripts): AgentTranscripts {
  const recent = [...new Set(transcripts.values())].sort((a, b) => (b.touchedAt ?? 0) - (a.touchedAt ?? 0))
  const keep = new Set<AgentTranscript>()
  let bytes = 0
  for (const transcript of recent) {
    const next = bytes + (transcript.retainedBytes ?? 0)
    if (keep.size >= AGENT_RETENTION.slots || next > AGENT_RETENTION.totalBytes) continue
    bytes = next
    keep.add(transcript)
  }
  return new Map([...transcripts].filter(([, transcript]) => keep.has(transcript)))
}
