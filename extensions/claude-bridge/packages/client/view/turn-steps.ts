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

import type { ChatRow } from './chat-row.js'
import { isPromptRow, isStep, isSystemRow, isThinkingOnly, latestTime, members, stepLabel, toolUses, turnTiming } from './turn-step-rows.js'
import { serviceCounts } from './service-counts.js'
import { workPauses, type WorkPauses } from './turn-work-pauses.js'
import { prettyToolName } from './row-kinds.js'
import { sameRows } from './stable-copies.js'
import { callIds, failedCalls, foldSettled, type FoldedTurn } from './settled-turns.js'

export const TURN_STEPS = 'turn_steps'

export interface TurnSteps {
  /** The turn's prompt row uuid (its key for the per-turn toggle). */
  turn: string
  /** Steps in this run: tool calls and thoughts, or rows when there were none. */
  steps: number
  tools?: number
  lastTool?: string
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
  /** Работа завершённых ходов перед последним в одной видимой группе. */
  priorMs?: number
  startMs?: number | undefined
  endMs?: number | undefined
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
  if (info.startMs === undefined) return info.priorMs
  const end = info.running ? (info.waitingSince ?? Math.max(now, info.endMs ?? now)) : info.endMs
  return end === undefined ? info.priorMs : (info.priorMs ?? 0) + Math.max(0, end - info.startMs - (info.waitMs ?? 0))
}

export type TurnStepsEntry = ChatRow & { _stepEntries: ChatRow[]; _turnSteps: TurnSteps }

export function isTurnSteps(entry: ChatRow): entry is TurnStepsEntry {
  return entry.type === TURN_STEPS && Array.isArray((entry as { _stepEntries?: unknown })._stepEntries)
}

/** A chat's waits on its question and permission cards while the view is open.
 *  The transcript records them too, but only once the call has ended: until then
 *  the view's own times keep them out of the worked time. */
export interface CardWaits {
  /** When the earliest card still open was asked. */
  since?: number
  spans: ReadonlyArray<readonly [number, number]>
}

export interface FoldOptions {
  showSystemLines?: boolean
  /** The chat is working on its last turn. */
  working: boolean
  /** tool_use_id → result, to count failed calls. */
  toolResults?: ReadonlyMap<string, { isError: boolean }> | undefined
  /** Rows the fold pass made last time, reused while their steps are the same
   *  objects so the viewer's row cache keeps hitting. */
  previous?: Map<string, TurnStepsEntry> | undefined
  /** The store holds (or held) a record with this uuid, drawn or not. Without
   *  it the record chain is not consulted. */
  known?: ((uuid: string) => boolean) | undefined
  /** Stops collected before invisible CLI interrupt records are filtered. */
  pauses?: WorkPauses | undefined
  /** Waits on the cards of this chat that this page has seen. */
  cards?: CardWaits | undefined
}

function parentOf(row: ChatRow): string | undefined {
  const parent = (members(row)[0] as { parentUuid?: unknown } | undefined)?.parentUuid
  return typeof parent === 'string' && parent ? parent : undefined
}

/** Where each turn begins: a prompt, or a row answering a prompt the store
 *  never got. */
function turnStarts(rows: readonly ChatRow[], known: FoldOptions['known']): boolean[] {
  return rows.map((row, k) => {
    if (isPromptRow(row)) return true
    if (!known || k === 0 || row.__streaming !== undefined) return false
    const parent = parentOf(row)
    return parent !== undefined && !known(parent)
  })
}

/** One turn, from its first row to the next turn's. `started`: that row begins
 *  the turn; without it the turn's prompt is in an earlier segment (after a
 *  compaction), and it folds the same way, timed from its first row. */
function foldTurn(rows: readonly ChatRow[], from: number, started: boolean, running: boolean,
  pauses: WorkPauses, options: FoldOptions): FoldedTurn {
  const folds: TurnStepsEntry[] = []
  const out: ChatRow[] = []
  const first = rows[0]!
  const name = String(first.uuid ?? from)
  const prompted = started && isPromptRow(first)
  const turn = prompted ? name : started ? `unprompted-${name}` : 'continued'
  let timing: ReturnType<typeof turnTiming> | undefined
  const foldable = (row: ChatRow) => isStep(row) && !(options.showSystemLines && isSystemRow(row))
  // Find the last run once. Copying the suffix at every prose break is quadratic.
  let lastStep = rows.length - 1
  while (lastStep >= 0 && !foldable(rows[lastStep]!)) lastStep--
  let i = 0
  while (i < rows.length) {
    const row = rows[i]!
    if ((prompted && i === 0) || i > lastStep || !foldable(row)) {
      out.push(row)
      i++
      continue
    }
    // Prose splits runs, including progress reports before the final answer.
    let j = i + 1
    while (j <= lastStep && foldable(rows[j]!)) j++
    const steps = rows.slice(i, j)
    const calls = steps.flatMap(toolUses)
    const key = `steps-${String(steps[0]!.uuid ?? `${turn}-${from + i}`)}`
    timing ??= turnTiming(rows, pauses)
    const last = j > lastStep
    const endMs = last ? timing.end : latestTime(steps)
    const live = running && j === rows.length && pauses.stoppedAt === undefined
    const info: TurnSteps = {
      turn,
      // Tool calls and thoughts are the steps; notes between them are not.
      steps: calls.length + steps.filter(isThinkingOnly).length || steps.length,
      ...(calls.length ? { tools: calls.length, lastTool: prettyToolName(calls.at(-1)?.name ?? 'tool') } : {}),
      failed: failedCalls(callIds(steps, calls), options.toolResults),
      ...serviceCounts(steps),
      startMs: timing.cursor,
      endMs,
      ...timing.waits(timing.cursor, endMs, live, options.cards?.since),
      running: live,
      current: stepLabel(steps),
    }
    timing.cursor = endMs ?? timing.cursor
    const old = options.previous?.get(key)
    const reuse =
      old && sameRows(old._stepEntries, steps) && JSON.stringify(old._turnSteps) === JSON.stringify(info)
    const fold: TurnStepsEntry = reuse
      ? old
      : { type: TURN_STEPS, uuid: key, timestamp: steps[0]!.timestamp, _stepEntries: steps, _turnSteps: info }
    folds.push(fold)
    out.push(fold)
    i = j
  }
  return { out, folds }
}

/** The displayed rows with each run of a turn's steps folded into one row.
 *  Returns the input array itself when nothing folds. */
export function foldTurnSteps(rows: readonly ChatRow[], options: FoldOptions): {
  rows: ChatRow[]
  folds: Map<string, TurnStepsEntry>
} {
  const folds = new Map<string, TurnStepsEntry>()
  const out: ChatRow[] = []
  const starts = turnStarts(rows, options.known)
  const recorded = options.pauses ?? workPauses(rows)
  const pauses = options.cards?.spans.length
    ? { ...recorded, spans: [...recorded.spans, ...options.cards.spans.map(([a, b]): [number, number] => [a, b])] } : recorded
  // A queued follow-up is visible, but the engine is still on the preceding turn.
  let liveEnd = rows.length
  while (liveEnd && rows[liveEnd - 1]!.submissionId) liveEnd--
  for (let from = 0, to = 1; from < rows.length; from = to++) {
    while (to < rows.length && !starts[to]) to++
    const started = starts[from]!
    const running = options.working && to === liveEnd
    const turnRows = rows.slice(from, to)
    const fold = () => foldTurn(turnRows, from, started, running, pauses, options)
    const turn = running ? fold() : foldSettled(turnRows, from, started, pauses, options, fold)
    for (const row of turn.out) out.push(row)
  }
  // Границы ходов нужны для часов. На экране разделяет только видимая строка.
  let write = 0
  for (let i = 0; i < out.length;) {
    const first = out[i++]!
    if (!isTurnSteps(first)) {
      out[write++] = first
      continue
    }
    const run = [first]
    while (i < out.length && isTurnSteps(out[i]!)) run.push(out[i++] as TurnStepsEntry)
    const item = visibleFold(run, options.previous)
    folds.set(String(item.uuid), item)
    out[write++] = item
  }
  out.length = write
  return { rows: folds.size === 0 ? (rows as ChatRow[]) : out, folds }
}

/** При догрузке слева сохраняем ключ уже показанного шага. Если между
 * частями пришёл вопрос, ключ остаётся только у части с этим шагом. */
function visibleFold(run: TurnStepsEntry[], previous: FoldOptions['previous']): TurnStepsEntry {
  const first = run[0]!
  const steps = run.length === 1 ? first._stepEntries : run.flatMap(item => item._stepEntries)
  let key = first.uuid!
  if (previous && !previous.has(key)) {
    const anchor = steps.find(row => row.uuid && previous.has('steps-' + row.uuid))
    if (anchor) key = 'steps-' + anchor.uuid
  }
  if (run.length === 1 && key === first.uuid) return first
  const info = { ...run.at(-1)!._turnSteps }
  if (run.length > 1) {
    const calls = steps.flatMap(toolUses)
    info.steps = calls.length + steps.filter(isThinkingOnly).length || steps.length
    info.failed = run.reduce((sum, item) => sum + item._turnSteps.failed, 0)
    if (calls.length) {
      info.tools = calls.length
      info.lastTool = prettyToolName(calls.at(-1)?.name ?? 'tool')
    }
    Object.assign(info, serviceCounts(steps))
    info.priorMs = run.slice(0, -1).reduce((sum, item) => sum + (workedMs(item._turnSteps, 0) ?? 0), 0)
  }
  const old = previous?.get(key)
  if (old && sameRows(old._stepEntries, steps) && JSON.stringify(old._turnSteps) === JSON.stringify(info)) return old
  return { ...first, uuid: key, _stepEntries: steps, _turnSteps: info }
}
