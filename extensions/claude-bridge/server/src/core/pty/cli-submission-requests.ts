// What the user asks of a message that is not delivered yet: Send now,
// Interrupt and send, Cancel, Dismiss, and Escape for all that wait.
import type { SubmissionQueue } from './cli-submission-queue'
import { final, releasePrepared, type Submission } from './cli-submission-state'
import { sessionInputPanelOpen } from './session-input-coordinator'
import { INTERRUPTED, INTERRUPTING, actionNotTaken, notWaiting } from './submission-cut-in'
import { interruptible } from './submission-actions'
import { untrackTerminalCommand } from './terminal-command-receipts'

export const RETURNED_BY_CANCEL = 'Not sent: you cancelled this message.'
export const RETURNED_BY_ESCAPE = 'Not sent: Escape stopped the turn before this message went.'

/** The running turn, as the user's request to interrupt it meets it. */
export interface TurnControl {
  abort(): boolean
  /** The interrupted work ended a moment ago. */
  justEnded(): boolean
  /** The interrupted work still runs. */
  pending(): boolean
}

/** Runs a client's action; a reason when it cannot. */
export function requestAction(queue: SubmissionQueue, turn: TurnControl, id: string, action: string): string | void {
  if (action === 'steer') action = 'push' // an older client's name for Send now
  const item = queue.items.get(id)
  if (!item) return notWaiting()
  if (action === 'dismiss' && item.state === 'uncertain') {
    // Close the receipt, not the CLI delivery; the outcome stays in the replay window so every view agrees.
    item.state = 'cancelled'
    item.committed = true
    item.warning = undefined
    item.dialogEpoch = undefined
    queue.stopAwaiting(item)
    untrackTerminalCommand(queue.session, item.id)
    queue.emit(item)
  } else if (action === 'cancel' && (item.state === 'queued' || withdrawn(queue, item))) {
    releasePrepared(item)
    queue.refuse(item, RETURNED_BY_CANCEL, true)
    if (!queue.onWay().includes(item)) return
    queue.letGo(item)
    queue.stopAwaiting(item)
    queueMicrotask(() => queue.changed())
  } else if (action === 'push' && item.state === 'queued') {
    if (queue.busy()) {
      if (!queue.offers(item, 'push')) return notTaken(queue, item, 'push')
      item.steer = true
    }
    item.prioritized = true
    queue.changed()
  } else if (action === 'interrupt' && interruptible(item, queue.mod)) interrupt(queue, turn, item)
  else if (action !== 'dismiss') return notWaiting(item.state)
}

function interrupt(queue: SubmissionQueue, turn: TurnControl, item: Submission): void {
  const { session } = queue
  const queued = item.state === 'queued'
  if (queued) item.prioritized = true
  const owned = sessionInputPanelOpen(session) || !!session.pendingElicitations?.size
  const again = !owned && queue.busy() && turn.justEnded()
  if (again || (!owned && turn.abort())) {
    if (queued) item.interrupt = true
    item.warning = again ? (queue.mod.promptWait?.(queue.handOffAt) ?? INTERRUPTED) : INTERRUPTING
    queue.emit(item)
  } else if (queued) {
    queue.changed()
    if (queue.items.get(item.id)?.state === 'queued') notTaken(queue, item, 'interrupt')
  }
  // Native CLI owns an already-handed-off message across abort. Resubmitting duplicates it.
}

/** Taken back on its way into the CLI, before Enter. */
function withdrawn(queue: SubmissionQueue, item: Submission): boolean {
  return item.state === 'sending' && item.acceptedAt === undefined && queue.mod.withdrawSubmission(item.id)
}

/** An action that cannot run now: the row says why (its wait reason, if any), with the actions that work now. */
function notTaken(queue: SubmissionQueue, item: Submission, action: string): void {
  item.warning ||= actionNotTaken(action, queue.busy(), queue.mod.steerWait?.())
  queue.emit(item)
}

/** Every message no engine has taken comes back once, as a refusal its sending view
 *  returns to its draft. Without a `warning` the person took them back with Escape. One handed to the CLI (sending, native, fallback) keeps its receipt. */
export function returnQueued(queue: SubmissionQueue, warning?: string): string[] {
  const returned: string[] = []
  for (const item of queue.items.values()) {
    if (item.state !== 'queued' || final(item)) continue
    releasePrepared(item)
    queue.refuse(item, warning ?? RETURNED_BY_ESCAPE, warning === undefined)
    returned.push(item.id)
  }
  return returned
}
