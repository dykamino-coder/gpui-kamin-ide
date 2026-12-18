import type { JsonlEntryData } from '../../types/jsonl'
import type { Submission } from '../../signals/submissions'
import { mergeSubmissionRows, pendingSubmissionRows } from '../../signals/submission-rows'
import type { RenderModel } from './derived-cache'
import { isHideableSystemLine } from './system-line-filter'
import type { TurnBoundaryContext } from './turn-boundary-context'
import { foldTurnSteps, type TurnStepsEntry } from './turn-steps'
import { separateThinkingRows } from './thinking-rows'
import { isLiveTurn, liveProse, liveTurn, projectLiveTurn } from './live-turn'

export interface DisplayRows {
  model: RenderModel
  receipts?: Submission[]
  hideSys: boolean
  working: boolean
  seen: TurnBoundaryContext['seen']
  index: TurnBoundaryContext['index']
  rows: JsonlEntryData[]
  folds: Map<string, TurnStepsEntry>
  streams: [source: number, target: number, prose: boolean][]
  live?: { target: number; sources: [source: number, member: number][] }
  hiddenSystemCount: number
  hasPending: boolean
  ver: string
}

// Filtering, local sends and folds move rows, but never absorb a streaming
// message. Remember its two positions once per structural change. No lookup
// by text or UUID: either may be shared by more than one row.
function streamPositions(source: JsonlEntryData[], rows: JsonlEntryData[]): DisplayRows['streams'] {
  const positions: DisplayRows['streams'] = []
  if (source === rows) return positions
  let target = rows.length - 1
  for (let i = source.length - 1; i >= 0; i--) {
    const row = source[i]!
    if (row.__streaming === undefined) continue
    while (target >= 0 && rows[target] !== row && rows[target] !== liveProse(row)) target--
    if (target < 0) break
    positions.push([i, target, rows[target] !== row])
    target--
  }
  return positions
}

/** One projection per mounted viewer. A text delta replaces only the live
 * objects in model.visibleMerged. A structural change produces a new model. */
export function displayRows(
  model: RenderModel,
  entries: JsonlEntryData[],
  receipts: Submission[] | undefined,
  hideSys: boolean,
  working: boolean,
  boundary: TurnBoundaryContext,
  previous?: DisplayRows,
): DisplayRows {
  const { seen, index, known, turnStartAt } = boundary
  if (previous && previous.model === model && previous.receipts === receipts &&
      previous.hideSys === hideSys && previous.working === working &&
      previous.seen === seen && previous.index === index) {
    for (const [source, target, prose] of previous.streams) {
      const row = model.visibleMerged[source]!
      previous.rows[target] = prose ? liveProse(row)! : row
    }
    if (previous.live) {
      const { target, sources } = previous.live
      const row = previous.rows[target]!
      if (isLiveTurn(row)) {
        for (const [source, member] of sources) row.live.entries[member] = model.visibleMerged[source]!
        previous.rows[target] = liveTurn(row.live.entries, String(row.uuid), model.toolResults)
      }
    }
    return previous
  }
  const pending = receipts?.length ? pendingSubmissionRows(entries, receipts) : []
  const visible = mergeSubmissionRows(model.visibleMerged, pending)
  const filter = hideSys && (model.systemLineCount > 0 || pending.length > 0)
  const shown = filter ? visible.filter(row => !isHideableSystemLine(row)) : visible
  const hiddenSystemCount = visible.length - shown.length
  const { rows, folds } = foldTurnSteps(separateThinkingRows(projectLiveTurn(shown, working, model.toolResults)), {
    working: false, toolResults: model.toolResults, previous: previous?.folds, known, turnStartAt,
  })
  const target = rows.findIndex(isLiveTurn)
  const active = rows[target]
  const positions = new Map(model.visibleMerged.map((row, i) => [row, i]))
  const live = active && isLiveTurn(active) ? { target, sources: active.live.entries.flatMap((row, member): [number, number][] =>
    row.__streaming !== undefined && positions.has(row) ? [[positions.get(row)!, member]] : []) } : undefined
  const receiptVersion = receipts?.map(item => `${item.id}:${item.state}:${item.uuid ?? ''}`).join(',') ?? ''
  return {
    model, receipts, hideSys, working, seen, index, rows, folds, live,
    streams: streamPositions(model.visibleMerged, rows),
    hiddenSystemCount, hasPending: pending.length > 0, ver: `${model.ver}:${receiptVersion}`,
  }
}
