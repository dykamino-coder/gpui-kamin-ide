// Whether a segment's history still fits into its engine's window while the
// leaving engine goes on writing (refreshSwitchContext).

import fs from 'node:fs'
import type { HandoffSource } from '../engine/handoff-source'
import type { ConversationContinuation } from './continuation'
import { prepareDelivery } from './prepare-delivery'
import { isTurnEntry } from './turn-entries'
import { logRows } from './log-rows'
import type { ConversationSegment } from './manifest'

const contextCosts = new WeakMap<
  ConversationSegment,
  {
    file: string
    from: number
    through: number
    estimate: NonNullable<ConversationContinuation['budget']>['estimate']
    legacy: string
    cost: number
  }
>()

export async function exceedsContext(
  file: string,
  segment: ConversationSegment,
  source: HandoffSource,
  continuation: ConversationContinuation | undefined,
): Promise<boolean> {
  const budget = continuation?.budget
  if (budget?.capacity === undefined) return false
  const from = segment.contextFrom ?? 0
  const legacy = JSON.stringify(source.legacyContexts ?? [])
  let counted = contextCosts.get(segment)
  if (
    !counted ||
    counted.file !== file ||
    counted.from !== from ||
    counted.estimate !== budget.estimate ||
    counted.legacy !== legacy ||
    counted.through > (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0)
  ) {
    counted = { file, from, through: from, estimate: budget.estimate, legacy, cost: 0 }
  }
  // The unified archive only appends. Count each complete record once rather
  // than rereading a hundred-megabyte conversation on every background tick.
  for await (const row of logRows(file, counted.through)) {
    for (const { entry } of prepareDelivery(null, [row], source, undefined).items)
      if (isTurnEntry(entry)) counted.cost += budget.estimate(entry.message?.content)
    counted.through = row.end
  }
  contextCosts.set(segment, counted)
  return counted.cost + (segment.historyBoundary ? budget.estimate(segment.historyBoundary) : 0) > budget.capacity
}
