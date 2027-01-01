import type { ChatRow } from './chat-row.js'
import { mergeSubmissionRows, pendingSubmissionRows, type ChatPart, type PendingSubmission } from '../session/submission-rows.js'
import type { RenderModel } from './render-model.js'
import { foldTurnSteps, type CardWaits, type TurnStepsEntry } from './turn-steps.js'
import { assistantParts, hasStreamSteps, separateThinkingRows } from './thinking-rows.js'

/** What the fold needs beyond the drawn rows: which records the store holds or
 *  held. The record chain decides where a turn begins, not which prompt row
 *  happens to be loaded. */
export interface TurnBoundaryContext {
  known?: ((uuid: string) => boolean) | undefined
  /** The input the fold result depends on (memo key). */
  seen?: Set<string> | undefined
  /** The chat's waits on its cards while this view is open. */
  cards?: CardWaits | undefined
}

export interface DisplayRows {
  model: RenderModel
  receipts?: PendingSubmission[] | undefined
  working: boolean
  part: ChatPart | undefined
  showSystemLines: boolean
  seen: TurnBoundaryContext['seen']
  cards: TurnBoundaryContext['cards']
  rows: ChatRow[]
  folds: Map<string, TurnStepsEntry>
  streams: [source: number, target: number, count: number][]
  foldedStreams: [source: number, row: ChatRow][]
  hasPending: boolean
  ver: string
}

// A text delta patches a contiguous run of prose. A live call or thought
// may also change the fold, so only reuse it while that source is unchanged.
function streamPositions(source: ChatRow[], rows: ChatRow[]) {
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
    const parts = assistantParts(row)
    const first = parts?.[0] ?? row
    while (target >= 0 && rows[target] !== first) target--
    if (target < 0) break
    positions.push([i, target--, parts?.length ?? 1])
  }
  return { streams: positions, foldedStreams }
}

/** One projection per mounted viewer. A text delta replaces only the live
 * objects in model.visibleMerged. A structural change produces a new model. */
export function displayRows(
  model: RenderModel,
  entries: ChatRow[],
  receipts: PendingSubmission[] | undefined,
  working: boolean,
  options: TurnBoundaryContext & { showSystemLines?: boolean; part?: ChatPart },
  previous?: DisplayRows,
): DisplayRows {
  const { seen, known, cards, part, showSystemLines = false } = options
  if (previous && previous.model === model && previous.receipts === receipts &&
      previous.working === working && previous.part?.after === part?.after && previous.part?.before === part?.before &&
      previous.showSystemLines === showSystemLines && previous.seen === seen && previous.cards === cards &&
      previous.foldedStreams.every(([i, row]) => model.visibleMerged[i] === row) &&
      previous.streams.every(([i, , count]) => {
        const row = model.visibleMerged[i]!
        return !hasStreamSteps(row) && (assistantParts(row)?.length ?? 1) === count
      })) {
    for (const [source, target, count] of previous.streams) {
      const row = model.visibleMerged[source]!
      const parts = assistantParts(row)
      for (let j = 0; j < count; j++) previous.rows[target + j] = parts?.[j] ?? row
    }
    return previous
  }
  const pending = receipts?.length ? pendingSubmissionRows(entries, receipts, part) : []
  const visible = mergeSubmissionRows(model.visibleMerged, pending)
  // Service records live inside step folds. Never discard them before the
  // fold, otherwise expanding it cannot show the complete ordered history.
  const { rows, folds } = foldTurnSteps(separateThinkingRows(visible), {
    working, showSystemLines, toolResults: model.toolResults, previous: previous?.folds, known, pauses: model.workPauses, cards,
  })
  const receiptVersion = receipts?.map(item => `${item.id}:${item.state}:${item.uuid ?? ''}`).join(',') ?? ''
  return {
    model, receipts, working, part, showSystemLines, seen, cards, rows, folds,
    ...streamPositions(model.visibleMerged, rows),
    hasPending: pending.length > 0, ver: `${model.ver}:${Number(showSystemLines)}:${receiptVersion}`,
  }
}
