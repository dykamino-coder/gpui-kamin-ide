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

/** An engine's native session of one conversation. */
export interface NativeSession {
  engine: AgentEngineId
  nativeId: string
  settingsDir: string
  model: string | null
}

export interface ContinuationContext {
  conversationId: string
  /** The unified log the items come from. */
  log: string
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
  /** The driver cannot create a native session from the conversation. */
  | 'no_native_seed'
  /** The driver tried to create one and failed. */
  | 'native_seed_failed'

export const CONTINUATION_FALLBACKS: ReadonlySet<string> = new Set<ContinuationFallback>([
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
   *  closed (a codex thread loads with the MCP servers only a running Bridge
   *  session provides). Used when there is neither sync nor seed; nothing is
   *  then written in the background. */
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
export function foreignTo(target: Pick<NativeSession, 'engine' | 'nativeId'>, items: readonly LogItem[]): LogItem[] {
  const own = heldBy(target)
  return items.filter((item) => !own(item.entry))
}

/** Whether a log entry came from the native session `target` itself: its
 *  engine wrote it under that session's id. */
export function heldBy(target: Pick<NativeSession, 'engine' | 'nativeId'>): (entry: JsonlEntry) => boolean {
  return (entry) => entry.sessionId === target.nativeId && lineEngine(entry) === target.engine
}

/** Tokens a native session is given in one delivery at most: half of the
 *  200k-token window Claude models have by default, so the engine keeps room
 *  for its own instructions, tools and a compaction. What does not fit goes as
 *  a digest (`ContinuationContext.earlier`). */
export const NATIVE_DELIVERY_BUDGET_TOKENS = 100_000

/** Tokens of content by the estimate the Claude CLI applies to messages it
 *  has no usage for (claude-code 2.1.177, the transcript token count): text
 *  length / 4, a fixed 2000 per image or document. */
export function estimateTokens(content: string | readonly ContentBlock[] | undefined): number {
  if (!content) return 0
  if (typeof content === 'string') return Math.round(content.length / 4)
  let n = 0
  for (const b of content) {
    // Images and documents are blocks the shared type does not name.
    const kind: string = b.type
    if (b.type === 'text') n += Math.round(b.text.length / 4)
    else if (kind === 'image' || kind === 'document') n += 2000
    else if (b.type === 'tool_result') n += estimateTokens(b.content)
    else if (b.type === 'tool_use') n += Math.round((b.name + JSON.stringify(b.input ?? {})).length / 4)
    else if (b.type === 'thinking') n += Math.round((b.thinking ?? '').length / 4)
    else n += Math.round(JSON.stringify(b).length / 4)
  }
  return n
}

/** Split the items for one delivery: the newest whole turns within `budget`
 *  tokens go natively, the rest before them as a digest. */
export function fitDelivery(
  items: readonly LogItem[],
  budget = NATIVE_DELIVERY_BUDGET_TOKENS,
): { earlier: LogItem[]; items: LogItem[] } {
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
      if (isTurnEntry(items[i]!.entry)) tokens += estimateTokens(items[i]!.entry.message?.content)
    if (tokens > budget) break
    cut = start
  }
  return { earlier: items.slice(0, cut), items: items.slice(cut) }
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
  target: Pick<NativeSession, 'engine' | 'nativeId'> | null,
  items: readonly LogItem[],
  source: HandoffSource,
): { items: LogItem[]; earlier?: string } {
  const fit = fitDelivery(target ? foreignTo(target, items) : items)
  if (!hasTurns(fit.earlier)) return { items: fit.items }
  const digest = buildHandoff(
    fit.earlier.map((i) => i.entry),
    { ...source, delta: false, earlier: true },
  )
  return { items: fit.items, ...(digest ? { earlier: digest.text } : {}) }
}

/** Whether the driver writes its native session only once the joining session
 *  has it open (syncOpen alone): nothing then in the background or in the
 *  plan, everything when the session opens. */
export function opensToWrite(continuation: ConversationContinuation | undefined): boolean {
  return Boolean(continuation?.syncOpen && !continuation.sync && !continuation.seed)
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
