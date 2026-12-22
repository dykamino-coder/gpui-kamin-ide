import type { JsonlEntryData } from '../types/jsonl'
import { hasCliXmlTags, isCaveatOnlyEntry, isSyntheticUserText } from '../components/jsonl-viewer/utils'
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

const outsideTurn = (e: JsonlEntryData) => e.isSidechain || e.subagentId || e.__streaming

const stopsTurn = (e: JsonlEntryData) =>
  e.interruptedByUser ||
  e.skippedByUser ||
  e.subtype === 'compact_boundary' ||
  isInterruptUserEntry(e) ||
  isSkippedUserEntry(e)

function startsTurn(e: JsonlEntryData): boolean {
  if (e.type !== 'user' || e.isMeta || e.isCompactSummary || outsideTurn(e) || stopsTurn(e)) return false
  const content = e.message?.content
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n') : ''
  return !isSyntheticUserText(text) && !hasCliXmlTags(text) && !isCaveatOnlyEntry(e) &&
    (typeof content === 'string'
      ? content.trim().length > 0
      : Array.isArray(content) && content.length > 0 && content.every((b) => b.type !== 'tool_result'))
}

/** A prompt starts the count anew, so only the rows from the last prompt on matter. */
export function analyzeTurns(entries: readonly JsonlEntryData[]): TurnAnalysis {
  let start = entries.length - 1
  while (start >= 0 && !startsTurn(entries[start]!)) start--
  const prompt = entries[start]
  const startedAt = Date.parse(prompt?.timestamp ?? '')
  if (!prompt?.uuid || !Number.isFinite(startedAt)) return { current: null }
  const current: TurnObservation = { key: prompt.uuid, startedAt, toolCalls: 0, repeatedCalls: 0, repeatedErrors: 0 }
  const seenCalls = new Set<string>()
  const seenResults = new Set<string>()
  const names = new Map<string, string>()
  let callSignature: string | undefined
  let errorSignature: string | undefined
  for (let i = start + 1; i < entries.length; i++) {
    const e = entries[i]!
    if (outsideTurn(e)) continue
    // Nothing after the turn's end starts another one: the prompt above is the last.
    if (stopsTurn(e)) return { current: null }
    const content = e.message?.content
    if (Array.isArray(content))
      for (const b of content) {
        if (e.type === 'assistant' && b.type === 'tool_use' && b.id && !seenCalls.has(b.id)) {
          seenCalls.add(b.id)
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
    if ((e.type === 'system' && e.subtype === 'turn_duration') ||
        (e.type === 'assistant' && e.message?.stop_reason === 'end_turn')) return { current: null }
  }
  return { current }
}

export function loopSignal(current: TurnObservation | null, now: number, liveWorking: boolean) {
  if (!liveWorking || !current || now < current.startedAt) return null
  if (current.repeatedErrors >= 3) return 'repeated-errors'
  if (current.repeatedCalls >= 4) return 'repeated-calls'
  return null
}
