// A turn's intermediate steps as ONE foldable row (owner task 10.12, for our
// hosts and for embedders of this library).
//
// A turn runs from a real user prompt to the next one. Its steps — tool calls
// and their results, thinking-only and intermediate notes between them — sit
// between the prompt and the answer; a long turn of 40 tool calls was 40+ rows
// of tape before the answer. The fold pass replaces each run of steps with one
// synthetic `turn_steps` row holding the steps it stands for (the same pattern
// as `tool_group`'s `_groupEntries`), so a folded turn takes one slot of the
// render window and its steps are neither rendered nor measured.
//
// What needs the reader is never folded: the prompt, the answer, a question or
// plan approval, a widget, an error that ended the turn, a compaction, a visible
// attachment, a task notification, and the live streaming row. Such a row splits
// the run where it stands. Rows arrive from every engine in the same projected
// shape, so nothing here knows an engine.
//
// Time comes from record timestamps only (never a page timer), so a reload,
// replay or restart shows the same "worked" time: start = the prompt's
// timestamp, end = the latest stamped row of the turn. A running turn shows
// now - start. A turn a compaction cut starts at its prompt in the earlier
// segment (`turnStartAt`, from the server's segment index).
//
// Where a turn begins does not depend on which rows are loaded: a step whose
// record parent the store has never held answers a prompt that has not arrived
// (an older page, a segment still loading), so it begins a turn of its own
// instead of joining the turn of whatever prompt row happens to sit above it.

import type { JsonlEntryData } from '../../types/jsonl'
import { earliestTime, isPromptRow, isStep, isThinkingOnly, latestTime, members, stepLabel, timeOf, toolUses, userWait } from './turn-step-rows'
import { isToolResultEntry } from './utils'

export { isPromptRow, stepLabel, workedText } from './turn-step-rows'

export const TURN_STEPS = 'turn_steps'

export interface TurnSteps {
  /** The turn's prompt row uuid (its key for the per-turn toggle). */
  turn: string
  /** Steps in this run: tool calls and thoughts, or rows when there were none. */
  steps: number
  /** Tool calls whose result is an error. */
  failed: number
  /** Prompt timestamp (ms) and the latest stamped row of the turn (ms). */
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

/** The start of the turn that the rows before the first turn start continue. */
function continuedStart(rows: readonly JsonlEntryData[], end: number, options: FoldOptions): number | undefined {
  for (let k = 0; k < end; k++) {
    const row = rows[k]!
    if (row.type === 'system' && (row as { subtype?: string }).subtype === 'compact_boundary') {
      const start = options.turnStartAt?.(row)
      if (start !== undefined) return start
    }
  }
  return earliestTime(rows.slice(0, end))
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
  let i = 0
  // Rows before the first prompt continue a turn whose prompt is in an earlier
  // segment (after a compaction): they fold the same way, timed from their first row.
  let prompt: JsonlEntryData | undefined
  let promptIndex = -1
  let turnEnd = 0
  let lastTool = -1
  let lastThought = -1
  let timing: Pick<TurnSteps, 'startMs' | 'endMs' | 'waitMs' | 'waitingSince'> | undefined
  // One pass per turn: where it ends, its last tool row and its last
  // thinking-only row (the answer comes after them). A turn with neither has no
  // steps to fold: its prose is the answer.
  // `own`: the turn's first row when it is a step itself (no prompt row).
  const bounds = (from: number, own = -1) => {
    timing = undefined
    turnEnd = from
    lastTool = -1
    lastThought = -1
    while (turnEnd < rows.length && (turnEnd === own || !starts[turnEnd])) {
      const row = rows[turnEnd]!
      if (row.type === 'tool_group' || (row.type === 'user' && isToolResultEntry(row))) lastTool = turnEnd
      else if (isThinkingOnly(row)) lastThought = turnEnd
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
    // The answer is the turn's last assistant row with text after its last
    // tool call: it stays in view, as does anything after it. While the turn
    // runs there is no answer yet: a note after the latest call is a step too,
    // so the row does not split and rejoin as the model goes on. A turn without
    // tool calls folds up to its last thought: its text after that is the answer.
    const running = options.working && promptIndex === lastStart
    const foldEnd = lastTool < 0 ? lastThought : running ? turnEnd - 1 : Math.max(lastTool, lastThought)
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
        startMs: prompt ? timeOf(prompt)
          : promptIndex >= 0 ? earliestTime(turnRows) : continuedStart(rows, turnEnd, options),
        endMs: latestTime(turnRows),
        ...userWait(turnRows),
      }
    }
    const info: TurnSteps = {
      turn,
      // Tool calls and thoughts are the steps; notes between them are not.
      steps: calls.length + steps.filter(isThinkingOnly).length || steps.length,
      failed: calls.filter((b) => b.id && options.toolResults?.get(b.id)?.isError).length,
      ...timing,
      running,
      current: stepLabel(steps),
    }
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
