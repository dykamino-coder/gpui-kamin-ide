// How the messages of a CLI end that will not settle them itself: its session
// ended, the chat moves to another engine, or its receipts can no longer be trusted.
import type { SubmissionQueue } from './cli-submission-queue'
import { matchStoredRows } from './cli-submission-rows'
import { final, releasePrepared, SESSION_ENDED, type CarriedSubmission } from './cli-submission-state'
import { storedRowsSince } from './stored-rows'
import { closeTerminalCommands, untrackTerminalCommand } from './terminal-command-receipts'

/** PTY loss has a final outcome too; late transport callbacks become inert. */
export function endWithSession(queue: SubmissionQueue): void {
  const { session, mod } = queue
  // The rows the CLI stored decide about what it was handed: a message without one never joined the chat.
  const stored = mod.storesPrompts && storedRowsSince(session, queue.awaiting[0]?.since)
  if (stored) matchStoredRows(queue, stored)
  const untaken = new Set(stored ? queue.awaiting.map((wait) => wait.item) : [])
  queue.capable = false
  closeTerminalCommands(session)
  for (const item of queue.items.values()) {
    if (final(item)) continue
    untrackTerminalCommand(session, item.id)
    releasePrepared(item)
    const withdrawn = item.state === 'sending' && mod.withdrawSubmission(item.id)
    if (item.state === 'queued' || withdrawn || untaken.has(item)) queue.refuse(item, SESSION_ENDED)
    else queue.unconfirm(item, 'Session ended before delivery was confirmed.')
  }
  queue.retired = true
  queue.letGo()
  queue.awaiting = []
}

/** Freeze before PTY destruction. Only these IDs can move automatically to
 * another CLI; native/claimed submits require the user's delivery decision. */
export function freeze(queue: SubmissionQueue): string[] {
  queue.capable = false
  const safe: string[] = []
  for (const item of queue.items.values()) {
    if (item.state === 'queued' || (item.state === 'sending' && queue.mod.withdrawSubmission(item.id))) {
      safe.push(item.id)
      item.state = 'cancelled'
    }
  }
  queue.letGo()
  return safe
}

/** Engine switch: messages this CLI never got move to the joining engine (in order), ones it got
 * but did not confirm go back to the user. Then this queue reports nothing: the joining session
 * owns these ids, and a late ack or exit of this CLI would contradict what that one reports. */
export function carryAway(queue: SubmissionQueue): { moved: CarriedSubmission[]; returned: CarriedSubmission[] } {
  const moved = new Set(freeze(queue))
  const out = { moved: [] as CarriedSubmission[], returned: [] as CarriedSubmission[] }
  for (const item of queue.items.values()) {
    const carried = { id: item.id, text: item.userText, createdAt: item.createdAt }
    if (moved.has(item.id)) out.moved.push(carried)
    else if (!final(item)) out.returned.push(carried)
    untrackTerminalCommand(queue.session, item.id)
  }
  queue.retired = true
  queue.items.clear()
  queue.awaiting = []
  queue.matchedRows.clear()
  return out
}

/** Nothing will confirm what the CLI already has (or this one message of it). */
export function unconfirmHandedOver(queue: SubmissionQueue, submissionId?: string): void {
  for (const item of queue.items.values()) {
    if (submissionId !== undefined && item.id !== submissionId) continue
    if (final(item) || (item.state !== 'native' && !queue.onWay().includes(item))) continue
    // The turn a text was steered into was interrupted: the CLI still holds the text
    // and runs it next. Its row, or an idle CLI without one, settles it (submission-overdue.ts).
    if (submissionId !== undefined && item.cutIn && queue.mod.steersQueue) {
      item.acceptedAt ??= Date.now()
      continue
    }
    untrackTerminalCommand(queue.session, item.id)
    releasePrepared(item)
    queue.unconfirm(item, 'Delivery could not be confirmed. Check the transcript before resending.')
    queue.letGo(item)
  }
  if (submissionId === undefined) queue.letGo()
}
