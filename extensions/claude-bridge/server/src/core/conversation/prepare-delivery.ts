// What a native session is given of the conversation: the original messages it does
// not hold, and the cut that is kept so a repeated delivery gives the same ones.

import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { HandoffSource } from '../engine/handoff-source'
import { restoreHistoryItem } from '../pty/message-file'
import type { DeliveryBudget } from './continuation'
import type { NativeSession } from './continuation-context'
import { HistoryWindow, type BoundedHistory } from './history-window'
import { stripLegacyContexts } from './legacy-context'
import type { LogItem } from './log-read'
import type { ConversationSegment } from './manifest'
import { addressMedia, mergeMedia } from './media-cut'
import { foreignTo, heldBy } from './native-segments'
import { asTurnEntry, hasTurns } from './turn-entries'

/** All original conversation items a native session (`target`; null: a new
 *  one) does not hold. The target CLI owns compaction of its own context. */
export function prepareDelivery(
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'> | null,
  items: readonly LogItem[],
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
): { items: LogItem[]; earlier?: string } {
  return deliveryParts(target, items, source, budget).delivery
}

function originalHistory(items: readonly LogItem[], source: HandoffSource): LogItem[] {
  // Every original message and tool result on both sides of a compaction, what
  // was said while an engine worked, and the summary it wrote (compaction-notice.ts).
  return stripLegacyContexts(
    items.map((item) => {
      const entry = asTurnEntry(item.entry)
      return restoreHistoryItem(entry === item.entry ? item : { ...item, entry }, source.messageFileRoots)
    }),
    source.legacyContexts,
  )
}

/** One delivery, put together from the rows of the conversation as they are read. */
export class DeliveryBuilder {
  private readonly window: HistoryWindow
  private readonly own: (entry: JsonlEntry) => boolean
  private from: number | undefined
  private to: number | undefined

  constructor(
    target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'> | null,
    private readonly source: HandoffSource,
    budget: DeliveryBudget | undefined,
  ) {
    this.window = new HistoryWindow(source, budget)
    this.own = target ? heldBy(target) : () => false
  }

  push(item: LogItem): void {
    this.from ??= item.offset
    this.to = item.end
    for (const original of originalHistory([item], this.source))
      if (!this.own(original.entry)) this.window.push(original)
  }

  finish(): PreparedDelivery {
    // Preserve the original record and its role, tool linkage and all images.
    // Older persisted cuts still use addressMedia on retry below.
    const delivery = this.window.finish()
    const to = this.to ?? 0
    return { from: this.from ?? 0, to, nativeFrom: delivery.items[0]?.offset ?? to, delivery }
  }
}

export interface PreparedDelivery {
  /** The rows it was made from. */
  from: number
  to: number
  nativeFrom: number
  delivery: BoundedHistory
}

function deliveryParts(
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'> | null,
  items: readonly LogItem[],
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
): PreparedDelivery {
  const builder = new DeliveryBuilder(target, source, budget)
  for (const item of items) builder.push(item)
  return builder.finish()
}

/** Freeze the cut before touching the native store, not after it succeeds. */
export function freezeDelivery(
  segment: ConversationSegment,
  { delivery, from, to, nativeFrom }: PreparedDelivery,
  persist: () => void,
): BoundedHistory {
  // Service rows need no receipt; freezing one would bound later deliveries.
  if (!hasTurns(delivery.items) && !delivery.earlier) return delivery
  segment.syncDelivery = { from, to, nativeFrom, ...(delivery.earlier ? { earlier: delivery.earlier } : {}) }
  persist()
  return delivery
}

export function prepareSegmentDelivery(
  segment: ConversationSegment,
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'>,
  items: readonly LogItem[],
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
  persist: () => void,
): { items: LogItem[]; earlier?: string } {
  if (!segment.syncDelivery) return freezeDelivery(segment, deliveryParts(target, items, source, budget), persist)
  const cut = segment.syncDelivery
  const foreign = foreignTo(
    target,
    originalHistory(
      items.filter((item) => item.offset >= cut.from && item.end <= cut.to),
      source,
    ),
  )
  const units =
    cut.mediaFrom === undefined || !budget
      ? { text: foreign, media: [] }
      : addressMedia(foreign, budget, cut.mediaBudget!)
  return {
    items: mergeMedia(
      units.text.filter((item) => item.offset >= cut.nativeFrom),
      units.media.filter((item) => item.offset >= cut.mediaFrom!),
    ),
    ...(cut.earlier ? { earlier: cut.earlier } : {}),
  }
}
