// What the transport reports of a message it was given: accepted, dropped
// before the CLI got it, or deferred before anything was written.
import type { SubmissionQueue } from './cli-submission-queue'
import { consumeAccepted, final, releasePrepared, type Submission } from './cli-submission-state'
import { sessionStartCommand, terminalTextDelivered, trackTerminalCommand } from './terminal-command-receipts'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import type { InputSurface } from './terminal-input-screen'
import { sessionCliControl } from './cli-control-registry'

/** The transport dropped the text before the CLI got it (a Ctrl+C at the prompt): it goes back to the user. */
export function dropped(
  queue: SubmissionQueue,
  item: Submission,
  reason = 'Not sent: the turn was stopped before this message reached the CLI.',
  states = ['sending', 'fallback'],
): void {
  if (item.committed || item.rejected || queue.items.get(item.id) !== item || !states.includes(item.state)) return
  queue.takenBack(item)
  releasePrepared(item)
  queue.refuse(item, reason)
  queue.changed()
}

/** The CLI's own word, by the message's id, that it never read it: that settles also one
 *  called unconfirmed meanwhile. */
export function unread(queue: SubmissionQueue, item: Submission): void {
  dropped(queue, item, undefined, ['sending', 'fallback', 'uncertain'])
}

/** The post-arm screen changed before any PTY write. Keep this very ID. */
export function deferred(queue: SubmissionQueue, item: Submission): void {
  if (final(item) || queue.retired || !['sending', 'fallback'].includes(item.state)) return
  queue.takenBack(item)
  item.state = 'queued'
  item.acceptedAt = undefined
  item.dialogEpoch = queue.dialogEpoch(true)
  item.warning = queue.mod.promptWait?.(queue.handOffAt)
  queue.emit(item)
  queue.changed()
}

export function accepted(queue: SubmissionQueue, item: Submission, terminal = false, boundary?: InputSurface): void {
  try {
    acceptOnce(queue, item, terminal, boundary)
  } finally {
    queue.changed()
  }
}

function acceptOnce(queue: SubmissionQueue, item: Submission, terminal: boolean, boundary?: InputSurface): void {
  if (final(item) || item.acceptedAt !== undefined || queue.retired) return
  item.acceptedAt = Date.now()
  const command = TERMINAL_COMMAND.test(item.userText)
  // Prompt-tracked deliveries keep turn context until the transcript confirms receipt, so a retry
  // resends the same package. Terminal fallback and slash commands have no read receipt: consumed now.
  if (terminal || command) consumeAccepted(item)
  if (!command) terminalTextDelivered(queue.session)
  if (command) commandAccepted(queue, item, boundary)
  else if (terminal) {
    item.state = 'fallback'
    item.committed = true
    queue.letGo(item)
    queue.emit(item)
  }
}

function commandAccepted(queue: SubmissionQueue, item: Submission, boundary?: InputSurface): void {
  item.state = 'fallback'
  let settled = false
  trackTerminalCommand(
    queue.session,
    item.id,
    item.userText,
    item.createdAt,
    (outcome) => {
      settled = true
      if (queue.retired) return
      // This queue owns the final outcome and its replay retention.
      if ('committed' in outcome) {
        item.committed = true
        item.warning = undefined
      } else if ('state' in outcome) {
        item.state = outcome.state
        item.warning = outcome.warning
      } else {
        item.state = 'cancelled'
        item.rejected = true
        item.warning = outcome.warning
      }
      queue.letGo(item)
      queue.stopAwaiting(item)
      queue.emit(item)
      // Finish removing the command's receipt before another command can own it.
      queueMicrotask(() => queue.changed())
    },
    (warning) => {
      if (item.warning === warning) return
      item.warning = warning
      queue.emit(item)
    },
    boundary,
  )
  if (settled) return
  if (!sessionStartCommand(item.userText, queue.session)) {
    item.committed = true
    if (queue.mod.holdsWhileBusy && queue.mod.promptWait) queue.commandAt = item.acceptedAt
  }
  queue.letGo(item)
  if (!sessionCliControl(queue.session)?.dialog.side.begin(item)) queue.emit(item)
}
