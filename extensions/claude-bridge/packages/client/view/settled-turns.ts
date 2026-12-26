// A finished turn folds to the same rows until something it was made of
// changes. The fold pass runs on every new record of a live chat; without this
// it re-read the times, waits and labels of every turn of the history.

import type { ChatRow } from './chat-row.js'
import type { FoldOptions, TurnStepsEntry } from './turn-steps.js'
import type { WorkPauses } from './turn-work-pauses.js'
import { sameRows } from './stable-copies.js'
import { toolUses } from './turn-step-rows.js'

export interface FoldedTurn {
  /** The turn's rows with each run of steps replaced by its fold. */
  out: ChatRow[]
  folds: TurnStepsEntry[]
}

interface SettledTurn extends FoldedTurn {
  rows: ChatRow[]
  /** Position in the list: names a fold whose rows have no uuid. */
  from: number
  started: boolean
  showSystemLines: boolean
  spans: WorkPauses['spans']
  /** Per fold: its tool calls, whose results can arrive in a later turn. */
  calls: string[][]
  /** When those calls were answered. */
  answered: (number | undefined)[]
}

const settled = new WeakMap<ChatRow, SettledTurn>()

export function failedCalls(ids: readonly string[], results: FoldOptions['toolResults']): number {
  return ids.filter((id) => results?.get(id)?.isError).length
}

export const callIds = (steps: readonly ChatRow[], calls = steps.flatMap(toolUses)): string[] =>
  calls.flatMap((call) => (call.id ? [call.id] : []))

const sameSpans = (a: WorkPauses['spans'], b: WorkPauses['spans']): boolean =>
  a.length === b.length && a.every(([from, to], i) => from === b[i]![0] && to === b[i]![1])

/** `fold`, answered from memory for a finished turn made of the same rows. */
export function foldSettled(
  rows: ChatRow[], from: number, started: boolean, pauses: WorkPauses,
  options: FoldOptions, fold: () => FoldedTurn,
): FoldedTurn {
  const { toolResults: results, showSystemLines = false } = options
  const { spans, answers } = pauses
  const first = rows[0]!
  const kept = settled.get(first)
  if (kept && kept.showSystemLines === showSystemLines && kept.from === from && kept.started === started && sameRows(kept.rows, rows) && sameSpans(kept.spans, spans)
    && kept.calls.flat().every((id, i) => answers.get(id)?.at === kept.answered[i])
    && kept.folds.every((item, i) => failedCalls(kept.calls[i]!, results) === item._turnSteps.failed)) return kept
  const made = fold()
  if (rows.every((row) => row.__streaming === undefined)) {
    const calls = made.folds.map((item) => callIds(item._stepEntries))
    settled.set(first, { ...made, rows, from, started, showSystemLines, spans, calls, answered: calls.flat().map((id) => answers.get(id)?.at) })
  }
  return made
}