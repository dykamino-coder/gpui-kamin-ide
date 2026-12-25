// What the next message waits for before it may go to the CLI, and the reason
// its row shows meanwhile.
import type { SubmissionQueue } from './cli-submission-queue'
import type { Submission } from './cli-submission-state'
import { getSessionInputSnapshot, sessionInputPanelOpen } from './session-input-coordinator'
import { LINK_NOTICE_MS, PROMPT_NOTICE_MS, STUCK_TURN_MS } from './submission-deadline'
import { BEHIND_EARLIER, TURN_WAIT, mayCutIn } from './submission-cut-in'
import { logSubmissionHold } from './submission-hold-log'
import { hasPendingTerminalCommand } from './terminal-command-receipts'

export class SubmissionHolds {
  promptWaitSince: number | undefined
  promptBackSince: number | undefined

  constructor(private queue: SubmissionQueue) {}

  /** How the message goes now: into the running turn or as the next one. */
  admit(item: Submission): 'held' | 'steer' | 'send' {
    const { session, mod, busy } = this.queue
    if (mod.holdsWhileBusy && !this.linkReady(item)) return 'held'
    const input = getSessionInputSnapshot(session)
    if (input.activeKind === 'preparation') return this.hold(item, 'Waiting for the CLI to finish starting up.')
    if (sessionInputPanelOpen(session) || session.pendingElicitations?.size)
      return this.hold(item, 'The native console picker owns input; close it before sending.')
    const steering = !!item.steer && busy() && !!mod.steer
    if (steering) {
      const why = mod.steerWait?.()
      if (why) return this.hold(item, why)
    }
    if (mod.holdsWhileBusy && !steering && !this.promptTakesLine(item)) return 'held'
    if (hasPendingTerminalCommand(session))
      return this.hold(item, 'Waiting for the CLI to finish the previous command.')
    if (this.queue.onWay().length && !(steering && this.queue.mayJoin()))
      return this.hold(
        item,
        'Waiting for the CLI to confirm an earlier message. Check its delivery status in the chat.',
      )
    if (input.rawInputDirty)
      return this.hold(item, 'The terminal composer has a draft. Clear or send it before delivering this message.')
    // Pending maintenance waits for idle; user input must not wait behind it during a long turn.
    if (input.activeKind || input.queuedSubmissions)
      return this.hold(item, 'Waiting for the current terminal input transaction to finish.')
    if (item.interrupt && busy()) return this.hold(item, 'Waiting for the CLI to finish interrupting the current turn.')
    return steering ? 'steer' : 'send'
  }

  private hold(item: Submission, warning: string): 'held' {
    if (item.warning !== warning) {
      item.warning = logSubmissionHold(
        this.queue.session,
        item.id,
        warning,
        this.queue.handOffAt,
        this.queue.onWay()[0],
      )
      this.queue.emit(item)
    }
    return 'held'
  }

  private linkReady(item: Submission): boolean {
    if (this.queue.mod.healthy()) {
      item.transportWaitSince = undefined
      return true
    }
    const silent = Date.now() - (item.transportWaitSince ??= Date.now())
    if (silent >= 30_000)
      this.queue.refuse(
        item,
        'Not sent: the CLI delivery connection did not become ready. Try again after it reconnects.',
      )
    else if (silent >= LINK_NOTICE_MS) this.hold(item, 'Waiting for the CLI delivery connection to become ready.')
    return false
  }

  /** Queued until the turn (or its interruption) ends and the prompt takes a line again: then at once. */
  private promptTakesLine(item: Submission): boolean {
    const { mod, busy, handOffAt } = this.queue
    const ahead = this.queue.onWay()[0]
    const now = Date.now()
    const notReady = mod.promptWait?.(handOffAt)
    if (busy()) {
      if (notReady)
        this.hold(
          item,
          notReady === TURN_WAIT && ahead?.cutIn && mayCutIn(this.queue.session, item) ? BEHIND_EARLIER : notReady,
        )
      // A turn status that outlives the prompt's return is stuck: say so.
      this.promptBackSince = mod.promptWait && !notReady ? (this.promptBackSince ?? now) : undefined
      // The prompt's own wait starts when the turn has ended.
      this.promptWaitSince = undefined
      if (this.promptBackSince !== undefined && now - this.promptBackSince >= STUCK_TURN_MS)
        this.hold(
          item,
          'The CLI shows its prompt but still reports a running turn. Stop the turn or cancel this message.',
        )
      return false
    }
    this.promptBackSince = undefined
    // A message in flight waits for its own receipt (admit).
    if (notReady && !ahead) {
      // Not on every hand-off's short wait: only a prompt that stays away.
      this.promptWaitSince ??= now
      if (now - this.promptWaitSince >= PROMPT_NOTICE_MS) this.hold(item, notReady)
      return false
    }
    this.promptWaitSince = undefined
    return true
  }
}
