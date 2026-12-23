// What one transcript record is to the resume repair (jsonl-repair.ts).
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import { LEGACY_AGENT_ENGINE } from '../engine/engines'
import { claudeContent } from './claude-content'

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

/** The record with its pictures in Claude's form, or null when they already are. */
export function withClaudeImages(row: Record<string, unknown>): string | null {
  const message = row.message as { content?: unknown } | undefined
  if (row.type !== 'user' || !Array.isArray(message?.content)) return null
  const content = claudeContent(message.content as ContentBlock[])
  if (JSON.stringify(content) === JSON.stringify(message.content)) return null
  return JSON.stringify({ ...row, message: { ...message, content } })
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
  if (m.stop_reason === null && !isInterruptedRealAssistant(e)) return true
  return false
}
