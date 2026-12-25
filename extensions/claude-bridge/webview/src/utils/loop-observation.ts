import type { JsonlEntryData } from '../types/jsonl'
import { hasCliXmlTags, isCaveatOnlyEntry, isSyntheticUserText } from '../components/jsonl-viewer/utils'
import { isMainChatUserEntry } from '../lib/transcript-roles'
import { isInterruptUserEntry, isSkippedUserEntry } from '../components/jsonl-viewer/prepare-jsonl-entries'

export interface TurnObservation {
  key: string
  startedAt: number
  toolCalls: number
  repeatedCalls: number
  repeatedErrors: number
}
export interface TurnAnalysis {
  current: TurnObservation | null
}

// Canonical comparison is local and bounded; arguments/results never leave
// this scan, enter UI state, storage, telemetry, or an agent message.
function signature(value: unknown): string | undefined {
  let budget = 8192
  const seen = new Set<object>()
  function visit(v: unknown, depth: number): string {
    if (depth > 12) throw new Error('deep')
    let out: string
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'string' && v.length > budget) throw new Error('large')
      out = JSON.stringify(v) ?? 'null'
    } else {
      if (seen.has(v)) throw new Error('cycle')
      seen.add(v)
      if (Array.isArray(v)) {
        if (v.length > 128) throw new Error('large')
        out = '[' + v.map((x) => visit(x, depth + 1)).join(',') + ']'
      } else {
        const keys = Object.keys(v).sort()
        if (keys.length > 128) throw new Error('large')
        out =
          '{' +
          keys.map((k) => JSON.stringify(k) + ':' + visit((v as Record<string, unknown>)[k], depth + 1)).join(',') +
          '}'
      }
      seen.delete(v)
    }
    budget -= out.length
    if (budget < 0) throw new Error('large')
    return out
  }
  try {
    return visit(value, 0)
  } catch {
    return undefined
  }
}

function ignored(e: JsonlEntryData) {
  return e.isSidechain || e.subagentId || e.__streaming
}

// Only the latest prompt can still be active. Avoid parsing tool arguments
// or retaining signatures from completed turns when new rows arrive.
function activePrompt(entries: readonly JsonlEntryData[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (ignored(e)) continue
    if (
      e.interruptedByUser ||
      e.skippedByUser ||
      e.subtype === 'compact_boundary' ||
      (e.type === 'system' && e.subtype === 'turn_duration') ||
      (e.type === 'assistant' && e.message?.stop_reason === 'end_turn')
    )
      return -1
    if (e.type !== 'user') continue
    if (isInterruptUserEntry(e) || isSkippedUserEntry(e)) return -1
    const content = e.message?.content
    if (e.isMeta || e.isCompactSummary || !content) continue
    let userText: string
    if (typeof content === 'string') {
      if (!content.trim()) continue
      userText = content
    } else {
      if (!Array.isArray(content) || !content.length || content.some((b) => b.type === 'tool_result')) continue
      userText = content
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('\n')
    }
    if (isMainChatUserEntry(e) && !isSyntheticUserText(userText) && !hasCliXmlTags(userText) && !isCaveatOnlyEntry(e))
      return i
  }
  return -1
}

export function analyzeTurns(entries: readonly JsonlEntryData[]): TurnAnalysis {
  const start = activePrompt(entries)
  const prompt = entries[start]
  if (!prompt?.uuid) return { current: null }
  const startedAt = Date.parse(prompt.timestamp ?? '')
  if (!Number.isFinite(startedAt)) return { current: null }
  const current: TurnObservation = {
    key: prompt.uuid,
    startedAt,
    toolCalls: 0,
    repeatedCalls: 0,
    repeatedErrors: 0,
  }
  const seenResults = new Set<string>()
  const names = new Map<string, string>()
  let callSignature: string | undefined
  let errorSignature: string | undefined
  for (let i = start + 1; i < entries.length; i++) {
    const e = entries[i]!
    if (ignored(e)) continue
    const content = e.message?.content
    if (Array.isArray(content))
      for (const b of content) {
        if (e.type === 'assistant' && b.type === 'tool_use' && b.id && !names.has(b.id)) {
          names.set(b.id, b.name ?? '')
          current.toolCalls++
          const next = signature([b.name, b.input])
          current.repeatedCalls = next !== undefined && next === callSignature ? current.repeatedCalls + 1 : 1
          callSignature = next
        }
        if (e.type === 'user' && b.type === 'tool_result' && b.tool_use_id && !seenResults.has(b.tool_use_id)) {
          seenResults.add(b.tool_use_id)
          const name = names.get(b.tool_use_id)
          const next =
            b.is_error && b._fullLen === undefined && name !== undefined ? signature([name, b.content]) : undefined
          current.repeatedErrors =
            next !== undefined && next === errorSignature ? current.repeatedErrors + 1 : next === undefined ? 0 : 1
          errorSignature = next
        }
      }
  }
  return { current }
}

export function loopSignal(current: TurnObservation | null, now: number, liveWorking: boolean) {
  if (!liveWorking || !current || now < current.startedAt) return null
  if (current.repeatedErrors >= 3) return 'repeated-errors'
  if (current.repeatedCalls >= 4) return 'repeated-calls'
  return null
}
