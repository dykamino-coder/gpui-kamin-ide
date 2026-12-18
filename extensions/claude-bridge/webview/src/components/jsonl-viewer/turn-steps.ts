// A turn's intermediate steps as ONE foldable row (owner task 10.12, for our
// hosts and for embedders of this library).
//
// A turn runs from a real user prompt to the next one. Its steps — tool calls
// and their results, thinking and service deliveries — sit
// between the prompt and the answer; a long turn of 40 tool calls was 40+ rows
// of tape before the answer. The fold pass replaces each run of steps with one
// synthetic `turn_steps` row holding the steps it stands for (the same pattern
// as `tool_group`'s `_groupEntries`), so a folded turn takes one slot of the
// render window and its steps are neither rendered nor measured.
//
// Human prompts and main-agent prose are never folded. Questions, plan approvals,
// widgets, generated media and the live streaming row also stay visible. They split
// the run where it stands. Rows arrive from every engine in the same projected
// shape, so nothing here knows an engine.
//
// Each block owns a consecutive part of the engine's recorded work. Queued
// time before its first engine record is excluded. Only the last block counts
// to now while running; waits on the person are clipped to each block once.
//
// Where a turn begins does not depend on which rows are loaded: a step whose
// record parent the store has never held answers a prompt that has not arrived
// (an older page, a segment still loading), so it begins a turn of its own
// instead of joining the turn of whatever prompt row happens to sit above it.

import type { JsonlEntryData } from '../../types/jsonl'
import { earliestTime, isPromptRow, isStep, isThinkingOnly, latestTime, members, stepLabel, toolUses, userWait } from './turn-step-rows'
import { serviceCounts } from './service-counts'
import { workPauses, type WorkPauses } from './turn-work-pauses'

export { isPromptRow, stepLabel, workedText } from './turn-step-rows'

export const TURN_STEPS = 'turn_steps'

export interface TurnSteps {
  /** The turn's prompt row uuid (its key for the per-turn toggle). */
  turn: string
  /** Steps in this run: tool calls and thoughts, or rows when there were none. */
  steps: number
  /** Tool calls whose result is an error. */
  failed: number
  taskFailed?: number
  taskCompleted?: number
  taskStopped?: number
  taskRunning?: number
  teammateReports?: number
  serviceEvents?: number
  serviceFailed?: number
  /** This block's share of the engine's recorded time (ms). */
  startMs?: number
  endMs?: number
  /** Time the turn waited on the person (a question, a plan approval) until
   *  its result was stamped, and the start of a wait still open (ms). */
  waitMs?: number
  waitingSince?: number
  /** The turn is the last one and the chat is working on it. */
  running: boolean
  /** One-line label of the latest step ("Read src/a.ts", "thinking"). */
  current: string
}

/** How long the turn worked: its span less the waits on the person. A running
 *  turn counts to `now`, or to the start of the wait it is in. */
export function workedMs(info: TurnSteps, now: number): number | undefined {
  if (info.startMs === undefined) return undefined
  const end = info.running ? (info.waitingSince ?? Math.max(now, info.endMs ?? now)) : info.endMs
  return end === undefined ? undefined : Math.max(0, end - info.startMs - (info.waitMs ?? 0))
}

export type TurnStepsEntry = JsonlEntryData & { _stepEntries: JsonlEntryData[]; _turnSteps: TurnSteps }

export function isTurnSteps(entry: JsonlEntryData): entry is TurnStepsEntry {
  return entry.type === TURN_STEPS && Array.isArray((entry as { _stepEntries?: unknown })._stepEntries)
}

export interface FoldOptions {
  /** The chat is working on its last turn. */
  working: boolean
  /** tool_use_id → result, to count failed calls. */
  toolResults?: Map<string, { isError: boolean }>
  /** Rows the fold pass made last time, reused while their steps are the same
   *  objects so the viewer's row cache keeps hitting. */
  previous?: Map<string, TurnStepsEntry>
  /** The store holds (or held) a record with this uuid, drawn or not. Without
   *  it the record chain is not consulted. */
  known?: (uuid: string) => boolean
  /** When the turn a compaction boundary cut began (ms), if known. */
  turnStartAt?: (boundary: JsonlEntryData) => number | undefined
  /** Stops collected before invisible CLI interrupt records are filtered. */
  pauses?: WorkPauses
}

function parentOf(row: JsonlEntryData): string | undefined {
  const parent = (members(row)[0] as { parentUuid?: unknown } | undefined)?.parentUuid
  return typeof parent === 'string' && parent ? parent : undefined
}

/** Where each turn begins: a prompt, or a row answering a prompt the store
 *  never got. */
function turnStarts(rows: readonly JsonlEntryData[], known: FoldOptions['known']): boolean[] {
  return rows.map((row, k) => {
    if (isPromptRow(row)) return true
    if (!known || k === 0 || row.__streaming !== undefined) return false
    const parent = parentOf(row)
    return parent !== undefined && !known(parent)
  })
}

function sameRows(a: readonly JsonlEntryData[], b: readonly JsonlEntryData[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** The displayed rows with each run of a turn's steps folded into one row.
 *  Returns the input array itself when nothing folds. */
export function foldTurnSteps(rows: readonly JsonlEntryData[], options: FoldOptions): {
  rows: JsonlEntryData[]
  folds: Map<string, TurnStepsEntry>
} {
  const folds = new Map<string, TurnStepsEntry>()
  const out: JsonlEntryData[] = []
  const starts = turnStarts(rows, options.known)
  const lastStart = starts.lastIndexOf(true)
  const pauses = options.pauses ?? workPauses(rows)
  let i = 0
  // Rows before the first prompt continue a turn whose prompt is in an earlier
  // segment (after a compaction): they fold the same way, timed from their first row.
  let prompt: JsonlEntryData | undefined
  let promptIndex = -1
  let turnEnd = 0
  let timing: { cursor?: number; end?: number; waits: ReturnType<typeof userWait> } | undefined
  // Find the turn once; each uninterrupted run of service rows becomes a fold.
  // `own`: the turn's first row when it is a step itself (no prompt row).
  const bounds = (from: number, own = -1) => {
    timing = undefined
    turnEnd = from
    while (turnEnd < rows.length && (turnEnd === own || !starts[turnEnd])) {
      turnEnd++
    }
  }
  bounds(0)
  while (i < rows.length) {
    const row = rows[i]!
    if (starts[i] && isPromptRow(row)) {
      prompt = row
      promptIndex = i
      bounds(i + 1)
      out.push(row)
      i++
      continue
    }
    if (starts[i]) {
      prompt = undefined
      promptIndex = i
      bounds(i, i)
    }
    if (!isStep(row)) {
      out.push(row)
      i++
      continue
    }
    // Prose splits runs, including progress reports before the final answer.
    const running = options.working && promptIndex === lastStart
    const foldEnd = turnEnd - 1
    if (i > foldEnd) {
      out.push(row)
      i++
      continue
    }
    let j = i
    while (j <= foldEnd && isStep(rows[j]!)) j++
    const steps = rows.slice(i, j)
    const calls = steps.flatMap(toolUses)
    const turn = prompt
      ? String(prompt.uuid ?? promptIndex)
      : promptIndex >= 0
        ? `unprompted-${String(rows[promptIndex]!.uuid ?? promptIndex)}`
        : 'continued'
    const key = `steps-${String(steps[0]!.uuid ?? `${turn}-${i}`)}`
    if (!timing) {
      const turnRows = rows.slice(Math.max(0, promptIndex), turnEnd)
      timing = {
        cursor: earliestTime(turnRows),
        end: latestTime(turnRows),
        waits: userWait(turnRows, pauses.spans),
      }
    }
    let next = j
    while (next <= foldEnd && !isStep(rows[next]!)) next++
    const last = next > foldEnd
    const endMs = last ? timing.end : latestTime(steps)
    const info: TurnSteps = {
      turn,
      // Tool calls and thoughts are the steps; notes between them are not.
      steps: calls.length + steps.filter(isThinkingOnly).length || steps.length,
      failed: calls.filter((b) => b.id && options.toolResults?.get(b.id)?.isError).length,
      ...serviceCounts(steps),
      startMs: timing.cursor,
      endMs,
      ...timing.waits(timing.cursor, endMs),
      running: running && last && pauses.stoppedAt === undefined,
      current: stepLabel(steps),
    }
    timing.cursor = endMs ?? timing.cursor
    const old = options.previous?.get(key)
    const reuse =
      old && sameRows(old._stepEntries, steps) && JSON.stringify(old._turnSteps) === JSON.stringify(info)
    const fold: TurnStepsEntry = reuse
      ? old
      : { type: TURN_STEPS, uuid: key, timestamp: steps[0]!.timestamp, _stepEntries: steps, _turnSteps: info }
    folds.set(key, fold)
    out.push(fold)
    i = j
  }
  return { rows: folds.size === 0 ? (rows as JsonlEntryData[]) : out, folds }
}

/** The fold that holds a row (by uuid), if any. */
export function foldHolding(folds: ReadonlyMap<string, TurnStepsEntry>, uuid: string): string | undefined {
  for (const [key, fold] of folds) {
    for (const step of fold._stepEntries) if (members(step).some((row) => row.uuid === uuid)) return key
  }
  return undefined
}
