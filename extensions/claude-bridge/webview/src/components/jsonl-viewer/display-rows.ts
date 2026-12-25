import type { JsonlEntryData } from '../../types/jsonl'
import type { Submission } from '../../signals/submissions'
import { mergeSubmissionRows, pendingSubmissionRows } from '../../signals/submission-rows'
import type { RenderModel } from './derived-cache'
import type { TurnBoundaryContext } from './turn-boundary-context'
import { foldTurnSteps, type TurnStepsEntry } from './turn-steps'
import { hasStreamSteps, separateThinkingRows } from './thinking-rows'

export interface DisplayRows {
  model: RenderModel
  receipts?: Submission[]
  working: boolean
  showSystemLines: boolean
  seen: TurnBoundaryContext['seen']
  cards: TurnBoundaryContext['cards']
  rows: JsonlEntryData[]
  folds: Map<string, TurnStepsEntry>
  streams: [source: number, target: number][]
  foldedStreams: [source: number, row: JsonlEntryData][]
  hasPending: boolean
  ver: string
}

// Patch plain prose by its position. A live call or thought may span multiple
// projected rows, so only reuse its fold while that source is unchanged.
function streamPositions(source: JsonlEntryData[], rows: JsonlEntryData[]) {
  const positions: DisplayRows['streams'] = []
  const foldedStreams: DisplayRows['foldedStreams'] = []
  let target = rows.length - 1
  for (let i = source.length - 1; i >= 0; i--) {
    const row = source[i]!
    if (row.__streaming === undefined) continue
    if (hasStreamSteps(row)) {
      foldedStreams.push([i, row])
      continue
    }
    while (target >= 0 && rows[target] !== row) target--
    if (target < 0) break
    positions.push([i, target--])
  }
  return { streams: positions, foldedStreams }
}

/** One projection per mounted viewer. A text delta replaces only the live
 * objects in model.visibleMerged. A structural change produces a new model. */
export function displayRows(
  model: RenderModel,
  entries: JsonlEntryData[],
  receipts: Submission[] | undefined,
  working: boolean,
  options: TurnBoundaryContext & { showSystemLines?: boolean },
  previous?: DisplayRows,
): DisplayRows {
  const { seen, known, cards, showSystemLines = false } = options
  if (previous && previous.model === model && previous.receipts === receipts &&
      previous.working === working && previous.showSystemLines === showSystemLines && previous.seen === seen && previous.cards === cards &&
      previous.foldedStreams.every(([i, row]) => model.visibleMerged[i] === row) &&
      previous.streams.every(([i]) => !hasStreamSteps(model.visibleMerged[i]!))) {
    for (const [source, target] of previous.streams) previous.rows[target] = model.visibleMerged[source]!
    return previous
  }
  const pending = receipts?.length ? pendingSubmissionRows(entries, receipts) : []
  const visible = mergeSubmissionRows(model.visibleMerged, pending)
  // Service records live inside step folds. Never discard them before the
  // fold, otherwise expanding it cannot show the complete ordered history.
  const { rows, folds } = foldTurnSteps(separateThinkingRows(visible), {
    working, showSystemLines, toolResults: model.toolResults, previous: previous?.folds, known, pauses: model.workPauses, cards,
  })
  const receiptVersion = receipts?.map(item => `${item.id}:${item.state}:${item.uuid ?? ''}`).join(',') ?? ''
  return {
    model, receipts, working, showSystemLines, seen, cards, rows, folds,
    ...streamPositions(model.visibleMerged, rows),
    hasPending: pending.length > 0, ver: `${model.ver}:${Number(showSystemLines)}:${receiptVersion}`,
  }
}
