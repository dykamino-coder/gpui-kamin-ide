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

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import type { ContinuationContext, NativeSession } from './continuation-context'
import type { LogItem } from './log-read'
import { MediaUnavailable } from './media'
export type { ContinuationContext, NativeDeliveryTimings, NativeSession } from './continuation-context'

/** A locked store cannot safely start an alternative delivery of the same turns. */
export class NativeStoreBusy extends Error {}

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
  /** The work of the other engines leaves the native session too little room. */
  | 'native_session_full'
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
  'native_session_full',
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
  /** A native file/database writer needs the prepared target closed for a
   * write, followed by resume of the SAME native ID. The transaction owns it. */
  openWrite?: 'restart'
  /** Opening an idle session establishes a network connection. Let the
   * background timer combine a question with its reply before opening it. */
  batchUntilReply?: boolean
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
  /** Legacy delivery allowance. New deliveries retain original text and images. */
  budget?: DeliveryBudget
}

/** Retained for reading persisted deliveries from older Bridge versions.
 * New deliveries preserve original text and available images; the receiving
 * native CLI owns compaction of its conversation. */
export interface DeliveryBudget {
  /** Token allowance shared by inline attachments in one delivery. */
  tokens: number
  /** Target's input window minus its reserve. Absent: not yet published by
   * the driver. The legacy media allowance `tokens` is not a text limit. */
  capacity?: number
  /** Tokens of one entry's content, as the engine counts content it has no
   *  usage for. */
  estimate(content: string | readonly ContentBlock[] | undefined): number
}

/** Whether initial delivery must wait for the joining session to open. */
export function opensToWrite(continuation: ConversationContinuation | undefined): boolean {
  return Boolean(continuation?.syncOpen && !continuation.seed)
}

/** Run a driver's sync; a missing operation or a failure is a fallback with a
 *  reason. A stopped CLI restart must undo the marker on delivery failure. */
export async function syncNative(
  continuation: ConversationContinuation | undefined,
  target: NativeSession,
  items: readonly LogItem[],
  context: ContinuationContext,
  op: 'sync' | 'syncOpen' = 'sync',
  transactional = false,
): Promise<ContinuationOutcome> {
  const write = continuation?.[op === 'syncOpen' && continuation.openWrite === 'restart' ? 'sync' : op]
  if (!write) return { kind: 'fallback', reason: 'no_native_sync' }
  try {
    return await write.call(continuation, target, items, context)
  } catch (err) {
    if (transactional || err instanceof NativeStoreBusy || err instanceof MediaUnavailable) throw err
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
    if (err instanceof NativeStoreBusy || err instanceof MediaUnavailable) throw err
    return { kind: 'fallback', reason: 'native_seed_failed', detail: err instanceof Error ? err.message : String(err) }
  }
}
