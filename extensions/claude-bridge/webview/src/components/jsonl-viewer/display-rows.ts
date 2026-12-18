import type { JsonlEntryData } from '../../types/jsonl'
import type { Submission } from '../../signals/submissions'
import { mergeSubmissionRows, pendingSubmissionRows } from '../../signals/submission-rows'
import type { RenderModel } from './derived-cache'
import type { TurnBoundaryContext } from './turn-boundary-context'
import { foldTurnSteps, type TurnStepsEntry } from './turn-steps'
import { separateThinkingRows } from './thinking-rows'
import { copyAssistantIdentity, stampAssistantIdentity } from './assistant-identity'

export interface DisplayRows {
  model: RenderModel
  receipts?: Submission[]
  hideSys: boolean
  working: boolean
  seen: TurnBoundaryContext['seen']
  index: TurnBoundaryContext['index']
  rows: JsonlEntryData[]
  folds: Map<string, TurnStepsEntry>
  streams: [source: number, target: number, row: JsonlEntryData][]
  hiddenSystemCount: number
  hasPending: boolean
  ver: string
}

// Filtering, local sends and folds move rows, but never absorb a streaming
// message. Remember its two positions once per structural change. No lookup
// by text or UUID: either may be shared by more than one row.
function streamPositions(source: JsonlEntryData[], rows: JsonlEntryData[]): DisplayRows['streams'] {
  const positions: DisplayRows['streams'] = []
  let target = rows.length - 1
  for (let i = source.length - 1; i >= 0; i--) {
    const row = source[i]!
    if (row.__streaming === undefined) continue
    while (target >= 0 && rows[target] !== row) target--
    if (target < 0) break
    positions.push([i, target--, row])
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
    for (const position of previous.streams) {
      const [source, target, row] = position
      const next = model.visibleMerged[source]!
      copyAssistantIdentity(row, next)
      previous.rows[target] = next
      position[2] = next
    }
    return previous
  }
  const pending = receipts?.length ? pendingSubmissionRows(entries, receipts) : []
  const visible = mergeSubmissionRows(model.visibleMerged, pending)
  // Service records live inside step folds. Never discard them before the
  // fold, otherwise expanding it cannot show the complete ordered history.
  const hiddenSystemCount = 0
  const { rows, folds } = foldTurnSteps(separateThinkingRows(visible), {
    working, toolResults: model.toolResults, previous: previous?.folds, known, turnStartAt, pauses: model.workPauses,
  })
  stampAssistantIdentity(rows)
  const receiptVersion = receipts?.map(item => `${item.id}:${item.state}:${item.uuid ?? ''}`).join(',') ?? ''
  return {
    model, receipts, hideSys, working, seen, index, rows, folds,
    streams: streamPositions(model.visibleMerged, rows),
    hiddenSystemCount, hasPending: pending.length > 0, ver: `${model.ver}:${receiptVersion}`,
  }
}
