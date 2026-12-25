// What a delivery takes from the conversation, read in one pass over its rows
// (log-rows.ts): nothing here holds more of a long chat than the target gets.

import type { ConversationSegment } from './manifest'
import type { DeliveryBudget, NativeSession } from './continuation'
import { DeliveryBuilder, freezeDelivery, prepareSegmentDelivery, type PreparedDelivery } from './prepare-delivery'
import { hasTurns } from './turn-entries'
import type { HandoffSource } from '../engine/handoff-source'
import type { BoundedHistory } from './history-window'
import type { LogRows } from './log-rows'
import type { LogItem } from './log-read'
import { WholeTurns } from './whole-turns'

/** Whether the rows hold a turn that is over. Reads up to the first one. */
export async function hasWholeTurn(rows: LogRows): Promise<boolean> {
  const turns = new WholeTurns()
  for await (const row of rows) if (hasTurns(turns.push(row))) return true
  return false
}

type Target = Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'>

export interface DeliveryRead {
  /** Every row was taken: no turn was left running at the end. */
  complete: boolean
  /** Where the last row taken ends; undefined: none was. */
  end: number | undefined
  /** Whether a turn is among them. */
  turns: boolean
  prepared: PreparedDelivery
}

async function pass(rows: LogRows, wholeOnly: boolean, take: (item: LogItem) => void) {
  const whole = new WholeTurns()
  let end: number | undefined
  let turns = false
  for await (const row of rows)
    for (const item of wholeOnly ? whole.push(row) : [row]) {
      end = item.end
      turns ||= hasTurns([item])
      take(item)
    }
  return { complete: !whole.running, end, turns }
}

/** The delivery made from `rows`. `wholeOnly`: a turn still running waits. */
export async function readDelivery(
  rows: LogRows,
  target: Target | null,
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
  wholeOnly = true,
): Promise<DeliveryRead> {
  const builder = new DeliveryBuilder(target, source, budget)
  const read = await pass(rows, wholeOnly, (item) => builder.push(item))
  return { ...read, prepared: builder.finish() }
}

/** The same for a segment, whose cut is frozen by `freeze` and repeated
 *  unchanged when an earlier attempt has frozen one already. */
export async function readSegmentDelivery(
  rows: LogRows,
  segment: ConversationSegment,
  target: Target,
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
  wholeOnly: boolean,
): Promise<Omit<DeliveryRead, 'prepared'> & { freeze(persist: () => void): BoundedHistory }> {
  const cut = segment.syncDelivery
  if (!cut) {
    const { prepared, ...read } = await readDelivery(rows, target, source, budget, wholeOnly)
    return { ...read, freeze: (persist) => freezeDelivery(segment, prepared, persist) }
  }
  const items: LogItem[] = []
  const read = await pass(rows, wholeOnly, (item) => {
    if (cut.mediaFrom !== undefined || item.offset >= cut.nativeFrom) items.push(item)
  })
  return { ...read, freeze: (persist) => prepareSegmentDelivery(segment, target, items, source, budget, persist) }
}
