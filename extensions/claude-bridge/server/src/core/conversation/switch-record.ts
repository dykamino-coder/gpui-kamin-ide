// Single source of truth for engine and in-engine model switch records.
//
// Every engine switch or in-engine model change records one canonical
// `system/engine_switch` entry carrying from/to engine, model and timestamp.
// Native transfer (portable-turns.ts) and text handoff (handoff.ts) both read
// that same entry to produce the synthetic notice models see, while the chat
// renders the exact same entry as one divider line.

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentEngineId } from '../../shared/agent-events'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { lineEngine } from '../../shared/engine-accounting'
import { engineDisplayName, isAgentEngineId } from '../engine/engines'

export const ENGINE_SWITCH_SUBTYPE = 'engine_switch'

export interface AgentIdentity {
  engine: AgentEngineId
  model: string | null
}

export type SwitchMarkerEntry = JsonlEntry & {
  type: 'system'
  subtype: typeof ENGINE_SWITCH_SUBTYPE
  engine: AgentEngineId
  model: string | null
  fromEngine?: AgentEngineId
  fromModel?: string | null
  level: 'info'
  content: string
}

export interface SwitchRecordInput {
  from?: AgentIdentity | null
  to: AgentIdentity & { label: string }
  sessionId: string
  parentUuid?: string | null
  uuid?: string
  timestamp?: string
}

export interface SingleEngineSwitchRecord {
  afterByte: number
  entry: SwitchMarkerEntry
}

export const SINGLE_ENGINE_SWITCHES_SUFFIX = '.bridge-switches.jsonl'

export function isSwitchEntry(entry: JsonlEntry | null | undefined): entry is SwitchMarkerEntry {
  return !!entry && entry.type === 'system' && (entry as { subtype?: unknown }).subtype === ENGINE_SWITCH_SUBTYPE
}

export function buildSwitchEntry(input: SwitchRecordInput): SwitchMarkerEntry {
  return {
    type: 'system',
    subtype: ENGINE_SWITCH_SUBTYPE,
    uuid: input.uuid ?? randomUUID(),
    parentUuid: input.parentUuid ?? null,
    timestamp: input.timestamp ?? new Date().toISOString(),
    sessionId: input.sessionId,
    ...(input.from ? { fromEngine: input.from.engine, fromModel: input.from.model } : {}),
    engine: input.to.engine,
    model: input.to.model,
    level: 'info',
    content: `→ ${input.to.label}`,
  } as SwitchMarkerEntry
}

function displayEngine(engine: string | null | undefined): string {
  if (!engine) return 'Unknown'
  return isAgentEngineId(engine) ? engineDisplayName(engine) : engine
}

function cleanModel(model: unknown): string | null {
  if (typeof model !== 'string') return null
  const trimmed = model.trim()
  return trimmed && trimmed !== '<synthetic>' ? trimmed : null
}

/** Human- and model-readable engine/model label, e.g. "Claude (claude-opus-4-6)". */
export function formatAgentIdentity(engine: string | null | undefined, model: string | null | undefined): string {
  const name = displayEngine(engine)
  const m = cleanModel(model)
  return m ? `${name} (${m})` : name
}

function switchFromOf(entry: SwitchMarkerEntry, fallbackFrom?: AgentIdentity | null): AgentIdentity | null {
  const rawEngine = (entry as { fromEngine?: unknown }).fromEngine
  const rawModel = (entry as { fromModel?: unknown }).fromModel
  if (typeof rawEngine === 'string' && isAgentEngineId(rawEngine)) {
    return { engine: rawEngine, model: cleanModel(rawModel) }
  }
  return fallbackFrom ?? null
}

function switchToOf(entry: SwitchMarkerEntry): { engine: string | null; model: string | null } {
  const rawEngine = (entry as { engine?: unknown }).engine
  const rawModel = (entry as { model?: unknown }).model
  const engine = typeof rawEngine === 'string' && rawEngine ? rawEngine : null
  const fallbackLabel = typeof entry.content === 'string' ? entry.content.replace(/^→\s*/, '').trim() || null : null
  return { engine, model: cleanModel(rawModel) ?? (!engine ? fallbackLabel : null) }
}

/** Compact one-line summary for truncated/compacted switch timelines. */
export function formatSwitchCompact(entry: SwitchMarkerEntry, fallbackFrom?: AgentIdentity | null): string {
  const from = switchFromOf(entry, fallbackFrom)
  const to = switchToOf(entry)
  const toText = to.engine ? formatAgentIdentity(to.engine, to.model) : (to.model ?? 'Unknown')
  const when = typeof entry.timestamp === 'string' && entry.timestamp ? ` at ${entry.timestamp}` : ''
  if (from) return `${formatAgentIdentity(from.engine, from.model)} → ${toText}${when}`
  return `→ ${toText}${when}`
}

/** Synthetic message delivered into every engine's history so all subsequent
 *  models know each switch and never attribute earlier replies to themselves. */
export function formatSwitchNotice(entry: SwitchMarkerEntry, fallbackFrom?: AgentIdentity | null): string {
  const from = switchFromOf(entry, fallbackFrom)
  const to = switchToOf(entry)
  const toText = to.engine ? formatAgentIdentity(to.engine, to.model) : (to.model ?? 'Unknown')
  const when = typeof entry.timestamp === 'string' && entry.timestamp ? ` at ${entry.timestamp}` : ''
  const transition = from ? `from ${formatAgentIdentity(from.engine, from.model)} to ${toText}` : `to ${toText}`
  return (
    `[Bridge system note: Model switched ${transition}${when}. ` +
    `Earlier assistant messages were written by the previously active engine/model — do not attribute them to yourself.]`
  )
}

/** Resolve the engine/model that authored an assistant entry. */
export function resolveAssistantAuthor(
  entry: JsonlEntry,
  tracked?: AgentIdentity | null,
): { engine: string; model: string | null; label: string } {
  const engine = lineEngine(entry)
  const entryModel = cleanModel(entry.message?.model) ?? cleanModel((entry as { model?: unknown }).model)
  const model = entryModel ?? (tracked && tracked.engine === engine ? tracked.model : null)
  return { engine, model, label: formatAgentIdentity(engine, model) }
}

/** Track active engine/model while scanning entries chronologically. */
export function updateTrackedAgent(current: AgentIdentity | null, entry: JsonlEntry): AgentIdentity | null {
  if (isSwitchEntry(entry)) {
    const rawEngine = (entry as { engine?: unknown }).engine
    if (typeof rawEngine === 'string' && isAgentEngineId(rawEngine)) {
      return { engine: rawEngine, model: cleanModel((entry as { model?: unknown }).model) }
    }
    return current
  }
  if (entry.type === 'assistant' && !entry.isSidechain) {
    const engine = lineEngine(entry)
    if (isAgentEngineId(engine)) {
      const model = cleanModel(entry.message?.model) ?? (current?.engine === engine ? current.model : null)
      return { engine, model }
    }
  }
  return current
}

/** Prefix transferred assistant text with its author tag, idempotently. */
export function attributeAssistantText(text: string, authorLabel: string): string {
  const prefix = `[${authorLabel}]`
  if (text.startsWith(`${prefix}\n`) || text === prefix) return text
  return `${prefix}\n${text}`
}

// ---------------------------------------------------------------------------
// Single-engine native transcript sidecar (Claude owns its native JSONL file,
// so Bridge never injects non-native system/engine_switch rows into it).
// ---------------------------------------------------------------------------

export function singleEngineSwitchesPath(nativeFile: string): string {
  return `${nativeFile}${SINGLE_ENGINE_SWITCHES_SUFFIX}`
}

export function appendSingleEngineSwitch(nativeFile: string, afterByte: number, entry: SwitchMarkerEntry): void {
  const sidecar = singleEngineSwitchesPath(nativeFile)
  fs.mkdirSync(path.dirname(sidecar), { recursive: true })
  const record: SingleEngineSwitchRecord = { afterByte, entry }
  fs.appendFileSync(sidecar, `${JSON.stringify(record)}\n`, { mode: 0o600 })
}

export function readSingleEngineSwitches(nativeFile: string): SingleEngineSwitchRecord[] {
  const sidecar = singleEngineSwitchesPath(nativeFile)
  let raw: string
  try {
    raw = fs.readFileSync(sidecar, 'utf8')
  } catch {
    return []
  }
  const out: SingleEngineSwitchRecord[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line) as SingleEngineSwitchRecord
      if (Number.isSafeInteger(parsed?.afterByte) && isSwitchEntry(parsed?.entry)) out.push(parsed)
    } catch {
      /* torn sidecar line */
    }
  }
  return out.sort((a, b) => a.afterByte - b.afterByte)
}

/** Stateful merger for multi-batch replay: anchors each sidecar switch once
 *  right after its `parentUuid` (or by timestamp within the batch window when
 *  unanchored), never dumping switches from other batches onto every chunk. */
export function createSingleEngineSwitchMerger(): {
  reset: () => void
  merge: (nativeFile: string, entries: readonly JsonlEntry[]) => JsonlEntry[]
} {
  let fileForState: string | null = null
  const emitted = new Set<string>()
  return {
    reset() {
      fileForState = null
      emitted.clear()
    },
    merge(nativeFile: string, entries: readonly JsonlEntry[]): JsonlEntry[] {
      if (fileForState !== nativeFile) {
        fileForState = nativeFile
        emitted.clear()
      }
      const switches = readSingleEngineSwitches(nativeFile)
      if (switches.length === 0) return [...entries]
      const seenInBatch = new Set(entries.map((e) => e.uuid).filter(Boolean))
      for (const id of seenInBatch) {
        if (switches.some((s) => s.entry.uuid === id)) emitted.add(id)
      }
      const pending = switches.map((s) => s.entry).filter((e) => !emitted.has(e.uuid))
      if (pending.length === 0) return [...entries]
      const byParent = new Map<string, SwitchMarkerEntry[]>()
      const unanchored: SwitchMarkerEntry[] = []
      for (const sw of pending) {
        if (sw.parentUuid) {
          const list = byParent.get(sw.parentUuid) ?? []
          list.push(sw)
          byParent.set(sw.parentUuid, list)
        } else {
          unanchored.push(sw)
        }
      }
      const batchTimestamps = entries.map((e) => e.timestamp).filter((t): t is string => typeof t === 'string' && !!t)
      const minTs = batchTimestamps.length ? batchTimestamps.reduce((a, b) => (a < b ? a : b)) : null
      const maxTs = batchTimestamps.length ? batchTimestamps.reduce((a, b) => (a > b ? a : b)) : null
      const out: JsonlEntry[] = []
      const placedUnanchored = new Set<string>()
      for (const sw of unanchored) {
        if (sw.timestamp && minTs && sw.timestamp <= minTs) {
          out.push(sw)
          emitted.add(sw.uuid)
          placedUnanchored.add(sw.uuid)
        }
      }
      for (const e of entries) {
        if (e.timestamp) {
          for (const sw of unanchored) {
            if (placedUnanchored.has(sw.uuid) || !sw.timestamp) continue
            if (sw.timestamp <= e.timestamp) {
              out.push(sw)
              emitted.add(sw.uuid)
              placedUnanchored.add(sw.uuid)
            }
          }
        }
        out.push(e)
        const after = e.uuid ? byParent.get(e.uuid) : undefined
        if (after) {
          for (const sw of after) emitted.add(sw.uuid)
          out.push(...after)
          byParent.delete(e.uuid)
        }
      }
      for (const sw of unanchored) {
        if (placedUnanchored.has(sw.uuid)) continue
        if (!sw.timestamp || !maxTs || sw.timestamp <= maxTs) {
          out.push(sw)
          emitted.add(sw.uuid)
        }
      }
      return out
    },
  }
}

/** Merge sidecar switches into a complete replayed entry array by parentUuid. */
export function mergeSingleEngineSwitches(nativeFile: string, entries: readonly JsonlEntry[]): JsonlEntry[] {
  const switches = readSingleEngineSwitches(nativeFile)
  if (switches.length === 0) return [...entries]
  const seen = new Set(entries.map((e) => e.uuid).filter(Boolean))
  const pending = switches.map((s) => s.entry).filter((e) => !seen.has(e.uuid))
  if (pending.length === 0) return [...entries]
  const byParent = new Map<string, SwitchMarkerEntry[]>()
  const unanchored: SwitchMarkerEntry[] = []
  for (const sw of pending) {
    if (sw.parentUuid) {
      const list = byParent.get(sw.parentUuid) ?? []
      list.push(sw)
      byParent.set(sw.parentUuid, list)
    } else {
      unanchored.push(sw)
    }
  }
  const out: JsonlEntry[] = [...unanchored]
  for (const e of entries) {
    out.push(e)
    const after = e.uuid ? byParent.get(e.uuid) : undefined
    if (after) {
      out.push(...after)
      byParent.delete(e.uuid)
    }
  }
  for (const leftover of byParent.values()) out.push(...leftover)
  return out
}
