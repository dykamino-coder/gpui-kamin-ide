// An engine switch continues the conversation in the joining engine's OWN
// native session when it has one (manifest.ts): an engine that ran in the
// conversation before keeps its session, with its turns in native form (signed
// reasoning, exact tool results, compaction, sub-agents). That session holds
// the conversation up to a byte of the unified log (`syncedTo`); what came
// after it — the delta — reaches it through the engine's driver
// (`ConversationContinuation`), natively when the driver can write it into the
// session, otherwise as a hidden block with the next user turn (handoff.ts).
//
// The core names no engine here: whether and how a session is brought up to
// date is the driver's. A driver that cannot (or fails) is a fallback with a
// named reason, logged with the switch.

import type { AgentEngineId } from '../../shared/agent-events'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import type { ConversationManifest, ConversationSegment } from './manifest'
import { lineEngine } from '../../shared/engine-accounting'
import { buildHandoff, type HandoffSource } from '../engine/handoff'
import { ENGINE_SWITCH_SUBTYPE, type LogItem } from './unified-log'
import { MediaUnavailable } from './media'

/** An engine's native session of one conversation. */
export interface NativeSession {
  engine: AgentEngineId
  nativeId: string
  previousNativeIds?: string[]
  settingsDir: string
  model: string | null
}

export interface ContinuationContext {
  conversationId: string
  /** The unified log the items come from. */
  log: string
  /** Stable owner of attachment sidecars, including the initial native seed. */
  conversationDir?: string
  /** The part of the conversation before the items that did not fit the
   *  delivery budget, digested (handoff.ts): written as one user turn ahead
   *  of the items. */
  earlier?: string
}

/** Why a native session was not brought up to date natively (a fixed code:
 *  it goes to the lifecycle log; details go to the warning log). */
export type ContinuationFallback =
  /** The driver has no operation for it. */
  | 'no_native_sync'
  /** The driver tried and failed (or refused the entries). */
  | 'native_sync_failed'
  /** The native session could not be readied for resume. */
  | 'native_session_gone'
  /** The engine started a new session instead of resuming it. */
  | 'native_session_lost'
  /** The engine cannot continue a native session at all. */
  | 'no_native_resume'
  /** The driver cannot create a native session from the conversation. */
  | 'no_native_seed'
  /** The driver tried to create one and failed. */
  | 'native_seed_failed'

export const CONTINUATION_FALLBACKS: ReadonlySet<string> = new Set<ContinuationFallback>([
  'no_native_resume',
  'no_native_sync',
  'native_sync_failed',
  'native_session_gone',
  'native_session_lost',
  'no_native_seed',
  'native_seed_failed',
])

type Fallback = { kind: 'fallback'; reason: ContinuationFallback; detail?: string }

export type ContinuationOutcome = { kind: 'delivered' } | Fallback

export type SeedOutcome = { kind: 'seeded'; nativeId: string } | Fallback

/** What a driver can do to bring its engine's native session up to the
 *  unified log. Every operation runs while nothing else writes that session,
 *  inside that session's write queue (`nativeSerialized`): its process is not
 *  running, or (syncOpen) the joining Bridge session holds it before its
 *  first turn.
 *
 *  A write must be idempotent: the position it brings the session to is saved
 *  after it, so a crash between the two repeats it with the same items. The
 *  driver skips what its session already holds (by the records' own ids), and
 *  writes a record's ids derived from the log entry's, never fresh ones. The
 *  items never hold the session's own entries (`foreignTo`). */
export interface ConversationContinuation {
  /** Append the log items (in order; a tool call may still wait for its
   *  result at the end) to the idle native session, natively. */
  sync?(target: NativeSession, items: readonly LogItem[], context: ContinuationContext): Promise<ContinuationOutcome>
  /** Append the log items to the native session the joining Bridge session
   *  has just opened — resumed, or started new for this conversation — before
   *  its first turn: for an engine whose session cannot be written while
   *  closed. Without seed, initial delivery waits for this operation; sync
   *  can independently maintain an existing idle session in the background. */
  syncOpen?(
    target: NativeSession,
    items: readonly LogItem[],
    context: ContinuationContext,
  ): Promise<ContinuationOutcome>
  /** Create a native session in `settingsDir` that holds the conversation
   *  `items` (the engine joins it for the first time); the engine resumes it. */
  seed?(
    target: { engine: AgentEngineId; settingsDir: string; model: string | null },
    items: readonly LogItem[],
    context: ContinuationContext,
  ): Promise<SeedOutcome>
  /** Remove a native session `seed` created that no engine went on to run
   *  (its start or the switch failed, or the engine began another session). */
  discard?(target: NativeSession): Promise<void>
  /** How much one write may hold (absent: everything). */
  budget?: DeliveryBudget
}

/** The write queue of one native session: readying it for resume (a repair of
 *  its file) and every write into it run one at a time. */
export function nativeKey(target: Pick<NativeSession, 'engine' | 'nativeId'>): string {
  return `native\0${target.engine}\0${target.nativeId}`
}

/** Run `step` in the write queue of a native session. */
export function nativeSerialized<T>(
  target: Pick<NativeSession, 'engine' | 'nativeId'>,
  step: () => Promise<T>,
): Promise<T> {
  return serialized(nativeKey(target), step)
}

/** The items a native session does not hold: entries its own process wrote
 *  are never given back to it. An engine left mid-answer keeps writing until
 *  its process exits, so its last entries land in the log after the switch
 *  marker — inside what the conversation's later segments hold — and would
 *  otherwise return to it a second time, without their native form. */
export function foreignTo(
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'>,
  items: readonly LogItem[],
): LogItem[] {
  const own = heldBy(target)
  return items.filter((item) => !own(item.entry))
}

/** Whether a log entry came from the native session `target` itself: its
 *  engine wrote it under that session's id. */
export function heldBy(
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'>,
): (entry: JsonlEntry) => boolean {
  const ids = new Set([target.nativeId, ...(target.previousNativeIds ?? [])])
  return (entry) => ids.has(entry.sessionId ?? '') && lineEngine(entry) === target.engine
}

/** Facts saved by the native pump, shared by every return to this store. Old
 *  manifests without these facts keep the identity-based filtering. */
export function nativeLogRanges(
  manifest: ConversationManifest,
  target: NativeSession,
): Array<{ from: number; to: number }> {
  return manifest.segments
    .filter((s) => s.engine === target.engine && s.settingsDir === target.settingsDir)
    .flatMap((s) => s.ownRanges ?? [])
}

/** How much of the conversation one delivery may give a native session, by
 *  the engine's own count: its window and its estimate are the engine's
 *  (the driver's), never the core's. What does not fit goes as a digest
 *  (`ContinuationContext.earlier`). */
export interface DeliveryBudget {
  /** Tokens one delivery holds at most. */
  tokens: number
  /** Tokens of one entry's content, as the engine counts content it has no
   *  usage for. */
  estimate(content: string | readonly ContentBlock[] | undefined): number
}

/** Split the items for one delivery: the newest whole turns within the
 *  budget go natively, the rest before them as a digest. Without a budget
 *  everything goes natively. */
export function fitDelivery(
  items: readonly LogItem[],
  budget: DeliveryBudget | undefined,
): { earlier: LogItem[]; items: LogItem[] } {
  if (!budget) return { earlier: [], items: [...items] }
  // Indices where a turn may start: no tool call of the items before waits.
  const starts: number[] = []
  const pending = new Set<string>()
  items.forEach((item, i) => {
    if (pending.size === 0) starts.push(i)
    track(pending, item.entry)
  })
  let tokens = 0
  let cut = items.length
  for (let s = starts.length - 1; s >= 0; s--) {
    const start = starts[s]!
    for (let i = start; i < (starts[s + 1] ?? items.length); i++)
      if (isTurnEntry(items[i]!.entry)) tokens += budget.estimate(items[i]!.entry.message?.content)
    if (tokens > budget.tokens) break
    cut = start
  }
  return { earlier: items.slice(0, cut), items: items.slice(cut) }
}

/** Media has its own identity and allowance; it never moves the text cut.
 * Oversized units use the lossless Read carrier in nativeMedia. */
function addressMedia(items: readonly LogItem[], tokens: number): { text: LogItem[]; media: LogItem[] } {
  const text: LogItem[] = []
  const media: LogItem[] = []
  for (const item of items) {
    const content = item.entry.message?.content
    if (!Array.isArray(content) || !isTurnEntry(item.entry)) {
      text.push(item)
      continue
    }
    const extract = (blocks: ContentBlock[], prefix = ''): ContentBlock[] =>
      blocks.flatMap((block, i) => {
        const key = `${prefix}${i}`
        if (block.type === 'tool_result' && Array.isArray(block.content))
          return [{ ...block, content: extract(block.content, `${key}.`) }]
        if (block.type !== 'image' && block.type !== 'attachment') return [block]
        const cost = block.source.type === 'base64' ? Math.max(256, Math.ceil(block.source.data.length / 4)) : 256
        media.push({
          ...item,
          entry: {
            ...item.entry,
            type: 'user',
            uuid: `${item.entry.uuid}:media:${key}`,
            bridgeMedia: { cost, tokens },
            message: { role: 'user', content: [block] },
          } as JsonlEntry,
        })
        return []
      })
    const ordinary = extract(content)
    if (ordinary.length)
      text.push({ ...item, entry: { ...item.entry, message: { ...item.entry.message!, content: ordinary } } })
  }
  return { text, media }
}

function mergeMedia(text: readonly LogItem[], media: readonly LogItem[]): LogItem[] {
  return [...text, ...media].sort((a, b) => a.offset - b.offset)
}

/** Index of the latest segment of `engine` that has a native session. */
export function lastNativeSegment(manifest: ConversationManifest, engine: AgentEngineId): number | null {
  for (let i = manifest.segments.length - 1; i >= 0; i--) {
    const s = manifest.segments[i]!
    if (s.engine === engine && s.nativeId) return i
  }
  return null
}

/** Byte of the unified log up to which segment `index`'s native session holds
 *  the conversation. A segment that is still the active one holds it all
 *  (`logSize`). */
export function syncedEnd(manifest: ConversationManifest, index: number, logSize: number): number {
  const segment = manifest.segments[index]!
  if (segment.syncedTo !== undefined) return segment.syncedTo
  return manifest.segments[index + 1]?.logStart ?? logSize
}

/** The native sessions of a conversation other than the running one: the
 *  latest segment of each (engine, native id), with where it is synced to. */
export function idleNativeSessions(
  manifest: ConversationManifest,
  logSize: number,
): Array<{ index: number; segment: ConversationSegment; from: number }> {
  const running = manifest.segments[manifest.active]
  const seen = new Set<string>()
  const out: Array<{ index: number; segment: ConversationSegment; from: number }> = []
  for (let i = manifest.segments.length - 1; i >= 0; i--) {
    const s = manifest.segments[i]!
    if (!s.nativeId) continue
    const key = `${s.engine}\0${s.nativeId}`
    if (seen.has(key)) continue
    seen.add(key)
    if (running && running.engine === s.engine && running.nativeId === s.nativeId) continue
    out.push({ index: i, segment: s, from: syncedEnd(manifest, i, logSize) })
  }
  return out
}

/** Entries that carry conversation: user/assistant turns of the main chain. */
export function isTurnEntry(e: JsonlEntry): boolean {
  return (e.type === 'user' || e.type === 'assistant') && !e.isSidechain
}

/** Follow which tool calls wait for their result after entry `e`. A switch
 *  marker closes them all: the engine that made them has left and never
 *  answers them in this conversation. */
function track(pending: Set<string>, e: JsonlEntry): void {
  const marker = e as JsonlEntry & { subtype?: unknown }
  if (marker.type === 'system' && marker.subtype === ENGINE_SWITCH_SUBTYPE) {
    pending.clear()
    return
  }
  if (!isTurnEntry(e) || !Array.isArray(e.message?.content)) return
  for (const block of e.message.content) {
    if (block.type === 'tool_use' && block.id) pending.add(block.id)
    else if (block.type === 'tool_result') pending.delete(block.tool_use_id)
  }
}

/**
 * The prefix of `items` made of whole turns: it ends after an entry where no
 * tool call is waiting for its result. A turn still running is left for
 * later, so no native session gets a call without its result; a call the
 * switch cut stops nothing past the switch.
 */
export function wholeTurns(items: readonly LogItem[]): LogItem[] {
  const pending = new Set<string>()
  let end = 0
  items.forEach((item, i) => {
    track(pending, item.entry)
    if (pending.size === 0) end = i + 1
  })
  return items.slice(0, end)
}

/** Whether the items hold anything a native session has to learn. */
export function hasTurns(items: readonly LogItem[]): boolean {
  return items.some((item) => isTurnEntry(item.entry))
}

/** What one delivery gives a native session (`target`; null: a new one): the
 *  items it does not hold, the newest within the budget, and the digest of
 *  the older ones that did not fit. */
export function prepareDelivery(
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'> | null,
  items: readonly LogItem[],
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
): { items: LogItem[]; earlier?: string } {
  return deliveryParts(target, items, source, budget).delivery
}

function deliveryParts(
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'> | null,
  items: readonly LogItem[],
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
) {
  // Compaction changes the model's context, not the archived conversation.
  // A boundary alone is not a receipt: only its completed summary supersedes
  // the prefix. Preserve file order (native compact timestamps can go back).
  let start = 0
  let boundary = false
  items.forEach(({ entry }, i) => {
    if (entry.isSidechain) return
    const marker = entry as JsonlEntry & { subtype?: unknown }
    if (marker.type === 'system' && marker.subtype === 'compact_boundary') boundary = true
    else if (boundary && entry.isCompactSummary && isTurnEntry(entry)) {
      start = i
      boundary = false
    }
  })
  const context = items.slice(start)
  const foreign = target ? foreignTo(target, context) : context
  const units = budget ? addressMedia(foreign, budget.tokens) : { text: foreign, media: [] }
  const fit = fitDelivery(units.text, budget)
  const digest = hasTurns(fit.earlier)
    ? buildHandoff(
        fit.earlier.map((i) => i.entry),
        { ...source, delta: false, earlier: true },
      )
    : null
  return {
    nativeFrom: fit.items[0]?.offset ?? items.at(-1)?.end ?? 0,
    ...(budget ? { mediaFrom: context[0]?.offset ?? 0, mediaBudget: budget.tokens } : {}),
    delivery: { items: mergeMedia(fit.items, units.media), ...(digest ? { earlier: digest.text } : {}) },
  }
}

/** Freeze the cut before touching the native store, not after it succeeds. */
export function prepareSegmentDelivery(
  segment: ConversationSegment,
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'>,
  items: readonly LogItem[],
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
  persist: () => void,
): { items: LogItem[]; earlier?: string } {
  if (!segment.syncDelivery) {
    const parts = deliveryParts(target, items, source, budget)
    const { delivery } = parts
    // A service row needs no receipt. Freezing it would bound every later
    // retry to a range that cannot deliver anything.
    if (!hasTurns(delivery.items) && !delivery.earlier) return delivery
    segment.syncDelivery = {
      from: items[0]?.offset ?? 0,
      to: items.at(-1)?.end ?? 0,
      nativeFrom: parts.nativeFrom,
      ...(parts.mediaFrom !== undefined ? { mediaFrom: parts.mediaFrom, mediaBudget: parts.mediaBudget } : {}),
      ...(delivery.earlier ? { earlier: delivery.earlier } : {}),
    }
    persist()
    return delivery
  }
  const cut = segment.syncDelivery
  const foreign = foreignTo(
    target,
    items.filter((item) => item.offset >= cut.from && item.end <= cut.to),
  )
  const units = cut.mediaFrom === undefined ? { text: foreign, media: [] } : addressMedia(foreign, cut.mediaBudget!)
  return {
    items: mergeMedia(
      units.text.filter((item) => item.offset >= cut.nativeFrom),
      units.media.filter((item) => item.offset >= cut.mediaFrom!),
    ),
    ...(cut.earlier ? { earlier: cut.earlier } : {}),
  }
}

/** Whether initial delivery must wait for the joining session to open. */
export function opensToWrite(continuation: ConversationContinuation | undefined): boolean {
  return Boolean(continuation?.syncOpen && !continuation.seed)
}

/** Run a driver's sync; a missing operation or a failure is a fallback with a
 *  reason, never an exception. */
export async function syncNative(
  continuation: ConversationContinuation | undefined,
  target: NativeSession,
  items: readonly LogItem[],
  context: ContinuationContext,
  op: 'sync' | 'syncOpen' = 'sync',
): Promise<ContinuationOutcome> {
  const write = continuation?.[op]
  if (!write) return { kind: 'fallback', reason: 'no_native_sync' }
  try {
    return await write.call(continuation, target, items, context)
  } catch (err) {
    if (err instanceof MediaUnavailable) throw err
    return { kind: 'fallback', reason: 'native_sync_failed', detail: err instanceof Error ? err.message : String(err) }
  }
}

/** Run a driver's seed, like `syncNative`. */
export async function seedNative(
  continuation: ConversationContinuation | undefined,
  target: { engine: AgentEngineId; settingsDir: string; model: string | null },
  items: readonly LogItem[],
  context: ContinuationContext,
): Promise<SeedOutcome> {
  if (!continuation?.seed) return { kind: 'fallback', reason: 'no_native_seed' }
  try {
    return await continuation.seed(target, items, context)
  } catch (err) {
    if (err instanceof MediaUnavailable) throw err
    return { kind: 'fallback', reason: 'native_seed_failed', detail: err instanceof Error ? err.message : String(err) }
  }
}

// One continuation step at a time per conversation: the background sync and a
// switch never write the same native session together.
const queues = new Map<string, Promise<unknown>>()

export function serialized<T>(conversationId: string, step: () => Promise<T>): Promise<T> {
  const prev = queues.get(conversationId) ?? Promise.resolve()
  const next = prev.then(step, step)
  const tail = next.catch(() => {})
  queues.set(conversationId, tail)
  void tail.then(() => {
    if (queues.get(conversationId) === tail) queues.delete(conversationId)
  })
  return next
}
