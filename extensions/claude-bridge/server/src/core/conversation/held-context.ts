// How much of its context an engine's own session holds while another engine runs
// the chat: what its engine reported last, and the conversation's rows since.
// Nothing compacts a waiting session, so without a bound the work of the other
// engines fills it, and its engine would compact at the first turn after a return.

import { engineContextOf } from '@kamin/bridge-contracts/engine-accounting'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { BoundedMap } from '../utils/bounded-map'
import type { HandoffSource } from '../engine/handoff-source'
import type { DeliveryBudget } from './continuation'
import { abandonedRanges } from './active-history'
import { nextLineStart, type LogItem } from './log-read'
import type { ConversationManifest } from './manifest'
import { heldBy, nativeLogRanges } from './native-segments'
import { prepareDelivery } from './prepare-delivery'
import { isTurnEntry } from './turn-entries'

/** Log bytes before the end of an engine's part searched for its last report. */
const REPORT_LOOKBACK = 4 * 1024 * 1024

export interface HeldContext {
  /** The engine's last report; null: none in the rows that were read. */
  reported: number | null
  /** Estimate of the rows of other engines since that report. */
  added: number
}

type Counted = HeldContext & { from: number; through: number }

// The log only grows, so each row is counted once. Forgetting costs one reading.
const counted = new BoundedMap<string, Counted>(256)

/** The context after this answer, as its engine counted it. */
function reportedBy(entry: JsonlEntry): number | null {
  const fact = engineContextOf(entry)
  if (fact !== null) return fact
  const usage = entry.type === 'assistant' && isTurnEntry(entry) ? entry.message?.usage : undefined
  if (!usage) return null
  const tokens =
    (usage.input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.output_tokens ?? 0)
  return tokens > 0 ? tokens : null
}

/** The session of segment `index`, once it has the conversation up to `to`. */
export interface HeldQuery {
  log: string
  manifest: ConversationManifest
  index: number
  to: number
  source: HandoffSource
  estimate: DeliveryBudget['estimate']
  lookback?: number
}

async function count(query: HeldQuery, from: number): Promise<Counted> {
  const { log, manifest, to, source, estimate } = query
  const segment = manifest.segments[query.index]!
  const key = `${log}\0${segment.engine}\0${segment.nativeId}`
  const known = counted.get(key)
  const state: Counted =
    known && known.from === from && known.through <= to
      ? { ...known }
      : { from, through: from, reported: null, added: 0 }
  const written = heldBy({ ...segment, nativeId: segment.nativeId! })
  const ranges = nativeLogRanges(manifest, segment)
  const own = (row: LogItem) => written(row.entry) || ranges.some((r) => row.offset >= r.from && row.end <= r.to)
  const add = (row: LogItem) => {
    state.through = row.end
    if (own(row)) {
      const tokens = reportedBy(row.entry)
      if (tokens !== null) Object.assign(state, { reported: tokens, added: 0 })
      return
    }
    for (const { entry } of prepareDelivery(null, [row], source, undefined).items)
      if (isTurnEntry(entry)) state.added += estimate(entry.message?.content)
  }
  await abandonedRanges(log, to, { from: state.through, add })
  counted.set(key, state)
  return state
}

export async function heldContext(query: HeldQuery): Promise<HeldContext> {
  const { segments } = query.manifest
  const { engine, nativeId } = segments[query.index]!
  const lookback = query.lookback ?? REPORT_LOOKBACK
  let held: HeldContext = { reported: null, added: 0 }
  // An engine that was only passed through reported nothing in that segment.
  for (let i = query.index; i >= 0 && held.reported === null; i--) {
    const s = segments[i]!
    if (s.engine !== engine || s.nativeId !== nativeId) continue
    // Its last answers are at the end of its part, which may be very long.
    const start = s.logStart ?? 0
    const end = Math.min(segments[i + 1]?.logStart ?? query.to, query.to)
    const near = end - start > lookback ? nextLineStart(query.log, end - lookback) : start
    held = await count(query, near)
    if (held.reported === null && near > start) held = await count(query, start)
  }
  return held
}

/** Whether the rows of other engines leave the session too little room to work. */
export async function overfilled(query: HeldQuery, limit: number): Promise<boolean> {
  const held = await heldContext(query)
  return held.added > 0 && (held.reported ?? 0) + held.added > limit
}
