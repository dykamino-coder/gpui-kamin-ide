import type { JsonlEntryData } from '../types/jsonl'
import { hasCliXmlTags, isCaveatOnlyEntry, isSyntheticUserText } from '../components/jsonl-viewer/utils'
import { isInterruptUserEntry, isSkippedUserEntry } from '../components/jsonl-viewer/prepare-jsonl-entries'

export interface CompletedTurn {
  key: string
  endedAt: number
  durationMs: number
  toolCalls: number
}
export interface TurnObservation {
  key: string
  startedAt: number
  toolCalls: number
  repeatedCalls: number
  repeatedErrors: number
}
export interface TurnAnalysis {
  completed: CompletedTurn[]
  current: TurnObservation | null
}

// Canonical comparison stays inside this local observer; arguments/results
// never enter UI state, storage, telemetry, or an agent message.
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

interface ScanState {
  completed: CompletedTurn[]
  current: TurnObservation | null
  seenCalls: Set<string>
  seenResults: Set<string>
  names: Map<string, string>
  callSignature?: string
  errorSignature?: string
}
const emptyState = (): ScanState => ({
  completed: [],
  current: null,
  seenCalls: new Set(),
  seenResults: new Set(),
  names: new Map(),
})
const cloneState = (state: ScanState): ScanState => ({
  ...state,
  completed: state.completed.slice(),
  current: state.current && { ...state.current },
  seenCalls: new Set(state.seenCalls),
  seenResults: new Set(state.seenResults),
  names: new Map(state.names),
})

function scan(state: ScanState, entries: readonly JsonlEntryData[], from: number, to: number): void {
  const { completed, seenCalls, seenResults, names } = state
  let { current, callSignature, errorSignature } = state
  function finish(endedAt: number, durationMs?: number) {
    if (!current) return
    const duration = durationMs ?? endedAt - current.startedAt
    if (Number.isFinite(duration) && duration > 0 && Number.isFinite(endedAt)) {
      completed.push({ key: current.key, endedAt, durationMs: duration, toolCalls: current.toolCalls })
      if (completed.length > 40) completed.shift()
    }
    current = null
  }
  for (let index = from; index < to; index++) {
    const e = entries[index]!
    if (e.isSidechain || e.subagentId || e.__streaming) continue
    if (
      e.interruptedByUser ||
      e.skippedByUser ||
      e.subtype === 'compact_boundary' ||
      isInterruptUserEntry(e) ||
      isSkippedUserEntry(e)
    ) {
      current = null
      continue
    }
    const at = Date.parse(e.timestamp ?? '')
    const content = e.message?.content
    const userText =
      e.type !== 'user'
        ? ''
        : typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter((b) => b.type === 'text')
                .map((b) => b.text ?? '')
                .join('\n')
            : ''
    const isPrompt =
      e.type === 'user' &&
      !e.isMeta &&
      !e.isCompactSummary &&
      !isSyntheticUserText(userText) &&
      !hasCliXmlTags(userText) &&
      !isCaveatOnlyEntry(e) &&
      (typeof content === 'string'
        ? content.trim().length > 0
        : Array.isArray(content) && content.length > 0 && content.every((b) => b.type !== 'tool_result'))
    if (isPrompt) {
      // An interrupted/incomplete previous turn never trains the baseline.
      current =
        Number.isFinite(at) && e.uuid
          ? {
              key: e.uuid,
              startedAt: at,
              toolCalls: 0,
              repeatedCalls: 0,
              repeatedErrors: 0,
            }
          : null
      seenCalls.clear()
      seenResults.clear()
      names.clear()
      callSignature = undefined
      errorSignature = undefined
    }
    if (!current) continue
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
    if (e.type === 'system' && e.subtype === 'turn_duration') finish(at, e.durationMs)
    else if (e.type === 'assistant' && e.message?.stop_reason === 'end_turn') finish(at)
  }
  Object.assign(state, { current, callSignature, errorSignature })
}

/** Resume only a verified prefix; retain one checkpoint for a replaced live tail. */
export class TurnAnalyzer {
  private state = emptyState()
  private checkpoint = emptyState()
  private prefixLength = 0
  private length = 0

  update(entries: readonly JsonlEntryData[], preserved = 0): TurnAnalysis {
    let from: number
    if (preserved >= this.length && entries.length >= this.length) from = this.length
    else if (preserved >= this.prefixLength && entries.length >= this.prefixLength) {
      this.state = cloneState(this.checkpoint)
      from = this.prefixLength
    } else {
      this.state = emptyState()
      from = 0
    }
    const tail = Math.max(0, entries.length - 1)
    if (from <= tail) {
      scan(this.state, entries, from, tail)
      this.checkpoint = cloneState(this.state)
      this.prefixLength = tail
      scan(this.state, entries, tail, entries.length)
    }
    this.length = entries.length
    return { completed: this.state.completed.slice(), current: this.state.current && { ...this.state.current } }
  }
}

export function analyzeTurns(entries: readonly JsonlEntryData[]): TurnAnalysis {
  return new TurnAnalyzer().update(entries)
}

