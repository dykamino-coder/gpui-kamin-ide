// Client IDs follow native queue deliveries; the stored prompt row in the transcript is the read receipt.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { deliver } from './cli-submission-delivery'
import { carryAway, endWithSession, freeze, unconfirmHandedOver } from './cli-submission-endings'
import { SubmissionHolds } from './cli-submission-holds'
import { dropped } from './cli-submission-outcomes'
import { SubmissionQueue } from './cli-submission-queue'
import { SubmissionStop } from './submission-stop'
import { requestAction, returnQueued, type TurnControl } from './cli-submission-requests'
import { matchStoredRows, turnedAway } from './cli-submission-rows'
import {
  final,
  releasePrepared,
  type CarriedSubmission,
  type PrepareSubmission,
  type Submission,
} from './cli-submission-state'
import { launchRefusal } from './launch-phase'
import { isTerminalResponseInput } from './session-input-coordinator'
import { sendToClient } from './session-io'
import { cutInByDefault, DRAFT_WAIT, mayCutIn } from './submission-cut-in'
import { SubmissionAlarm } from './submission-deadline'
import { overdueDelivery } from './submission-overdue'
import { forgetQueueReceipt } from './submission-receipts'
import type { SubmissionTransport } from './submission-transport'
import { terminalCommandAdmission, untrackTerminalCommand } from './terminal-command-receipts'
export type { SubmissionTransport } from './submission-transport'
export type { PrepareSubmission, CarriedSubmission } from './cli-submission-state'
export { RETURNED_BY_ESCAPE } from './cli-submission-requests'

export class CliSubmissions {
  private queue: SubmissionQueue
  private holds: SubmissionHolds
  private alarm: SubmissionAlarm
  private turn: TurnControl
  readonly halt: SubmissionStop
  private draining = false
  private owed = false

  constructor(
    private session: PtySession,
    private mod: SubmissionTransport,
    private busy: () => boolean,
    abort: () => boolean,
    dialogEpoch: () => string | undefined = () => undefined,
    stop: Pick<TurnControl, 'justEnded' | 'pending'> = { justEnded: () => false, pending: () => false },
  ) {
    this.turn = { abort, justEnded: () => stop.justEnded(), pending: () => stop.pending() }
    this.queue = new SubmissionQueue(session, mod, busy, dialogEpoch, () => this.changed())
    this.holds = new SubmissionHolds(this.queue)
    this.alarm = new SubmissionAlarm(this.queue, this.holds)
    this.halt = new SubmissionStop(this.queue, abort)
    mod.onDraft = () => this.queue.waiting(DRAFT_WAIT)
  }

  get capable(): boolean {
    return this.queue.capable
  }

  /** A submission the CLI has not read yet: the session still owes it a turn. */
  pending(): boolean {
    return this.queue.pending()
  }

  pendingId(id: string): boolean {
    return this.queue.pendingId(id)
  }

  sent(text: string): boolean {
    for (const item of this.queue.items.values())
      if (!item.rejected && item.state !== 'queued' && item.userText.trim() === text) return true
    return false
  }

  /** Every id still tracked; a client drops pending receipts missing from it. */
  ids(): string[] {
    return [...this.queue.items.keys()]
  }

  replay(): void {
    for (const item of this.queue.items.values()) this.queue.emit(item, true)
  }

  replayId(id: string): boolean {
    return this.queue.replayId(id)
  }

  waiting(warning?: string): void {
    this.queue.waiting(warning)
  }

  refreshDialog(warning?: string): void {
    this.queue.refreshDialog(warning)
  }

  transcript(entries: readonly JsonlEntry[]): void {
    matchStoredRows(this.queue, entries)
  }

  submit(id: string, text: string, userText = text, prepare?: PrepareSubmission): boolean {
    if (!id || id.length > 128) return false
    const { items } = this.queue
    if (this.replayId(id)) return true
    // A queue that holds every message never hands one to the terminal
    // instead: it refuses with the reason, and the client gets the text back.
    const refuse = (warning: string) => {
      if (!this.mod.holdsWhileBusy) return false
      this.queue.emit({ id, text, userText, state: 'cancelled', rejected: true, warning, createdAt: Date.now() })
      return true
    }
    if (Buffer.byteLength(text) > 131_072) return refuse('Not sent: the message is too long for the terminal.')
    if (!this.capable || this.session.state !== 'running' || (!this.mod.holdsWhileBusy && !this.mod.healthy()))
      return refuse('Not sent: the CLI is not running.')
    if ([...items.values()].filter((i) => i.state === 'queued').length >= 64)
      return refuse('Not sent: 64 messages already wait for the CLI.')
    // Retain a bounded receipt window for reconnect/repeated frames.
    if (items.size >= 256) {
      for (const [key, item] of items) {
        if (final(item) && !this.queue.awaiting.some((wait) => wait.item === item)) {
          items.delete(key)
          forgetQueueReceipt(this.session, key)
          break
        }
      }
      if (items.size >= 256) return refuse('Not sent: too many messages wait for their receipts.')
    }
    const item: Submission = { id, text, userText, prepare, state: 'queued', createdAt: Date.now() }
    items.set(id, item)
    this.queue.emit(item)
    this.drain()
    this.alarm.set()
    return true
  }

  /** Runs a client's action; a reason when it cannot (the socket answers it). */
  action(id: string, action: string): string | undefined {
    try {
      return requestAction(this.queue, this.turn, id, action) || undefined
    } finally {
      this.alarm.set()
    }
  }

  /** Escape: every message no engine has taken comes back to its sender. */
  returnQueued(warning?: string): string[] {
    const returned = returnQueued(this.queue, warning)
    this.alarm.set()
    return returned
  }

  rawInput(data: string): void {
    if (isTerminalResponseInput(data)) return
    // Bridge holds its messages outside the CLI's queue: console keys (Ctrl+C, agy /rewind arrows)
    // cannot reorder them, and a draft they leave holds the next delivery (rawInputDirty).
    if (this.mod.holdsWhileBusy) return
    const nativeQueue = [...this.queue.items.values()].some((item) => item.state === 'native')
    // Idle history/picker navigation (also a chat command's picker) cannot edit a queued message.
    if ((nativeQueue && /\x1b(?:\[A|OA)/.test(data)) || this.queue.onWay().length) this.disableReceipts()
  }

  disableReceipts(): void {
    if (!this.capable) return
    this.queue.capable = false
    this.uncertain()
    sendToClient(this.session.ws, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: '',
      capable: false,
      warning: 'Native queue edited in the console; delivery receipts are disabled until a new CLI session.',
    })
  }

  /** `rejected`: the CLI answered that this message starts no turn; its transcript says why. */
  uncertain(submissionId?: string, rejected = false): void {
    if (rejected && submissionId !== undefined) turnedAway(this.queue, submissionId)
    else unconfirmHandedOver(this.queue, submissionId)
    this.alarm.set()
  }

  close(): void {
    this.alarm.off()
    if (this.queue.retired) return
    // A row that settles a message now must not send the next one.
    this.draining = true
    endWithSession(this.queue)
  }

  handoff(): string[] {
    this.alarm.off()
    return freeze(this.queue)
  }

  retire(): { moved: CarriedSubmission[]; returned: CarriedSubmission[] } {
    this.alarm.off()
    return carryAway(this.queue)
  }

  changed(): void {
    this.drain()
  }

  private drain(): void {
    if (this.queue.retired || !this.capable) return
    if (this.draining) {
      this.owed = true
      return
    }
    if (this.session.state !== 'running') return this.close()
    this.draining = true
    try {
      do {
        this.owed = false
        this.drainOnce()
      } while (this.owed && !this.queue.retired && this.session.state === 'running')
    } finally {
      this.draining = false
      this.alarm.set()
    }
  }

  private drainOnce(): void {
    const { queue } = this
    queue.refreshDialog()
    for (const sent of queue.onWay()) {
      const overdue = overdueDelivery(this.session, sent, this.mod, this.busy(), queue.handOffAt)
      if (!overdue) continue
      if ('waiting' in overdue) queue.waiting(overdue.waiting)
      else if ('notSent' in overdue) return dropped(queue, sent, overdue.notSent)
      else {
        releasePrepared(sent)
        untrackTerminalCommand(this.session, sent.id)
        queue.letGo(sent)
        queue.unconfirm(sent, overdue.unconfirmed)
      }
    }
    const queued = [...queue.items.values()].filter((i) => i.state === 'queued')
    const item = queued.find((i) => i.steer) ?? queued.find((i) => i.prioritized) ?? queued[0]
    if (!item) return
    // The CLI may run a message it already held after the interruption: the one
    // that asked for it goes into that turn, like any other.
    if (item.interrupt && !this.turn.pending()) item.interrupt = undefined
    if (!item.steer && this.busy() && mayCutIn(this.session, item) && cutInByDefault() && queue.offers(item, 'push'))
      item.steer = true
    // A CLI that never showed its first prompt holds nothing for good (launch-phase.ts).
    const refusal = launchRefusal(this.session) ?? terminalCommandAdmission(this.session, item.userText)
    if (refusal) return queue.refuse(item, refusal)
    const way = this.holds.admit(item)
    if (way === 'held') return
    deliver(queue, item, way === 'steer')
    // The next one may go into the same turn.
    if (way === 'steer') this.owed = true
  }
}
