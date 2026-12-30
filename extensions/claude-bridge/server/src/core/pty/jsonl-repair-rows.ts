// What one transcript record is to the resume repair (jsonl-repair.ts).
import { LEGACY_AGENT_ENGINE } from '../engine/engines'

export type Entry = {
  type?: string
  subtype?: string
  engine?: unknown
  uuid?: unknown
  parentUuid?: unknown
  isCompactSummary?: unknown
  isAbortedMidStream?: unknown
  message?: { id?: unknown; model?: unknown; stop_reason?: unknown; content?: unknown }
}

/** A record of another engine: the log is a chat that ran on several engines. */
export function isForeign(row: Record<string, unknown> | null): boolean {
  return typeof row?.engine === 'string' && row.engine !== LEGACY_AGENT_ENGINE
}

/** True iff the entry came from a real /v1/messages response that completed. */
export function isCompletedRealAssistant(e: Entry | null): boolean {
  if (!e || e.type !== 'assistant') return false
  const m = e.message
  if (!m) return false
  if (typeof m.id !== 'string' || !m.id.startsWith('msg_')) return false
  if (m.model === '<synthetic>') return false
  // stop_reason: null means the stream was interrupted before message_stop.
  if (m.stop_reason === null || m.stop_reason === undefined) return false
  return true
}

/** The CLI deliberately saved an interrupted response, including its shown text. */
export function isInterruptedRealAssistant(e: Entry | null): boolean {
  return (
    e?.type === 'assistant' &&
    e.isAbortedMidStream === true &&
    typeof e.message?.id === 'string' &&
    e.message.id.startsWith('msg_') &&
    e.message.model !== '<synthetic>'
  )
}

/** A CLI-written compaction checkpoint: legitimate, resumable state that the
 *  repair must never treat as corruption or truncate across. Detects every
 *  on-disk shape: the `compact_boundary` system entry, `type:"compact-summary"`,
 *  the `isCompactSummary` flag, and the literal summary marker text some CLI
 *  versions write without the flag. */
export function isCompactCheckpoint(e: Entry | null): boolean {
  if (!e || typeof e !== 'object') return false
  if (e.type === 'system' && e.subtype === 'compact_boundary') return true
  if (e.type === 'compact-summary') return true
  if (e.isCompactSummary === true) return true
  const c = e.message?.content
  const text =
    typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b as { text?: string }).text ?? '').join(' ') : ''
  return /compacted\s*\(ctrl[+\s]*o/i.test(text)
}

/** True iff the assistant entry would break the previous_message_id chain. */
export function isBrokenAssistant(e: Entry | null): boolean {
  if (!e || e.type !== 'assistant') return false
  const m = e.message
  if (!m) return false
  if (m.model === '<synthetic>') return true
  if (typeof m.id !== 'string' || !m.id.startsWith('msg_')) return true
  // A text-only flush is safe to leave exactly as the CLI wrote it, even
  // without a stop reason. It is not a checkpoint: earlier open tool calls
  // must still be examined, and a mixed row must go with its results.
  if (m.stop_reason === null && !isInterruptedRealAssistant(e)) {
    const c = m.content
    if (typeof c === 'string') return !c.trim()
    return (
      !Array.isArray(c) ||
      !c.length ||
      !c.every((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim())
    )
  }
  return false
}

const blocks = (e: Entry): { type?: unknown; id?: unknown; tool_use_id?: unknown }[] =>
  Array.isArray(e.message?.content) ? (e.message.content as { type?: unknown }[]).filter(Boolean) : []

/** The tool calls an assistant record makes. */
export function toolCallIds(e: Entry): string[] {
  return blocks(e).flatMap((b) => (b.type === 'tool_use' && typeof b.id === 'string' ? [b.id] : []))
}

/** A user record that holds nothing but the results of these tool calls. */
export function answersOnly(e: Entry, calls: ReadonlySet<string>): boolean {
  const content = blocks(e)
  return (
    e.type === 'user' &&
    content.length > 0 &&
    content.every((b) => b.type === 'tool_result' && typeof b.tool_use_id === 'string' && calls.has(b.tool_use_id))
  )
}
