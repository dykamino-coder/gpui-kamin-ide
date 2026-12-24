// Client IDs follow native queue deliveries; the stored prompt row in the transcript is the read receipt.
import { publishQueueSubmission } from './submission-publication'
import { submissionActions } from './submission-actions'
import type { PtySession } from '../types/pty'
import {
  getSessionInputSnapshot,
  isTerminalResponseInput,
  sessionInputPanelOpen,
  submitCoordinatedText,
  sessionInputAllowed,
} from './session-input-coordinator'
import { sendToClient } from './session-io'
import { launchPhaseOf, launchRefusal } from './launch-phase'
import { forgetQueueReceipt, retainQueueReceipts } from './submission-receipts'
import { matchSubmissionQueue } from '@kamin/bridge-submissions'
import {
  closeTerminalCommands,
  hasPendingTerminalCommand,
  sessionStartCommand,
  trackTerminalCommand,
  terminalCommandAdmission,
  terminalTextDelivered,
  untrackTerminalCommand,
} from './terminal-command-receipts'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import type { InputSurface } from './terminal-input-screen'
import type { SubmissionTransport } from './submission-transport'
import { registeredTimers } from '../utils/registered-timers'
import { onInputActivity } from './input-activity'
import { logSubmissionHold } from './submission-hold-log'
import { storedRowsSince } from './stored-rows'
import { INTERRUPTED, INTERRUPTING, actionNotTaken, cutInByDefault, mayCutIn, notWaiting } from './submission-cut-in'
const { setTimeout, clearTimeout } = registeredTimers('cli-submissions.deadline')
export type { SubmissionTransport } from './submission-transport'
import {
  final,
  releasePrepared,
  SESSION_ENDED,
  type Submission,
  type Awaiting,
  type PrepareSubmission,
  type CarriedSubmission,
} from './cli-submission-state'
export type { PrepareSubmission, CarriedSubmission } from './cli-submission-state'
import { submissionDeadline, UNMATCHED_MS, PROMPT_NOTICE_MS, STUCK_TURN_MS } from './submission-deadline'
import { LINK_NOTICE_MS } from './submission-deadline'
export const RETURNED_BY_ESCAPE = 'Returned to your input: Escape stopped the turn before this message was sent.'

export class CliSubmissions {
  capable = true
  private items = new Map<string, Submission>()
  private dispatching: string | undefined
  /** When the last message went to the CLI (a queue that holds while busy). */
  private handOffAt = 0
  private promptWaitSince: number | undefined
  private promptBackSince: number | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private offActivity?: () => void
  private readonly activity = () => this.changed()
  private draining = false
  private owed = false
  /** In hand-off order, which is the order the CLI stores them in. */
  private awaiting: Awaiting[] = []
  /** Rows already matched: a range the watcher re-reads must not match twice. */
  private matchedRows = new Set<string>()
  /** The chat moved to another engine (retire). */
  private retired = false
  private advertised = new Map<string, string>()

  constructor(
    private session: PtySession,
    private mod: SubmissionTransport,
    private busy: () => boolean,
    private abort: () => boolean,
    private dialogEpoch: () => string | undefined = () => undefined,
    private justInterrupted: () => boolean = () => false,
  ) {
    retainQueueReceipts(session, (id) => this.items.has(id))
  }

  /** One concrete deadline. Readiness itself arrives through input activity. */
  private arm(): void {
    this.disarm()
    if (this.retired || !this.capable || !this.pending()) {
      this.offActivity?.()
      this.offActivity = undefined
      return
    }
    this.offActivity ??= onInputActivity(this.session, this.activity)
    const now = Date.now()
    const sent = this.dispatching === undefined ? undefined : this.items.get(this.dispatching)
    const next = submissionDeadline(
      now,
      sent,
      this.busy(),
      this.handOffAt,
      sent ? (this.mod.progressAt?.(sent.id) ?? 0) : 0,
      this.items.values(),
      this.promptWaitSince,
      this.promptBackSince,
      launchPhaseOf(this.session),
    )
    if (next === Infinity) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.changed()
    }, next - now)
    this.timer.unref()
  }

  private disarm(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private emit(item: Submission, snapshot = false): void {
    if (this.retired) return
    const actions = submissionActions(this.session, item, this.mod, this.busy(), this.dispatching)
    this.advertised.set(item.id, actions.join(','))
    publishQueueSubmission(this.session, item, snapshot, actions)
  }

  /** The transport dropped the text before the CLI got it (a Ctrl+C at the prompt): it goes back to the user. */
  private dropped(
    item: Submission,
    reason = 'Not sent: the turn was stopped before this message reached the CLI.',
  ): void {
    if (
      item.committed ||
      item.rejected ||
      this.items.get(item.id) !== item ||
      !['sending', 'fallback'].includes(item.state)
    )
      return
    untrackTerminalCommand(this.session, item.id)
    this.awaiting = this.awaiting.filter((wait) => wait.item !== item)
    if (this.dispatching === item.id) this.dispatching = undefined
    releasePrepared(item)
    this.refuse(item, reason)
    this.changed()
  }

  replay(): void {
    for (const item of this.items.values()) this.emit(item, true)
  }

  waiting(warning?: string): void {
    const item = this.dispatching === undefined ? undefined : this.items.get(this.dispatching)
    const epoch = this.dialogEpoch()
    if (!item || final(item) || (item.warning === warning && item.dialogEpoch === epoch)) return
    item.warning = warning
    item.dialogEpoch = epoch
    this.emit(item)
  }

  pendingId(id: string): boolean {
    const item = this.items.get(id)
    return !!item && !final(item)
  }

  refreshDialog(warning?: string): void {
    for (const item of this.items.values()) {
      if (final(item)) continue
      const epoch = this.dialogEpoch()
      const previousEpoch = item.dialogEpoch
      item.dialogEpoch = epoch
      const actions = submissionActions(this.session, item, this.mod, this.busy(), this.dispatching)
      if (previousEpoch === epoch && !warning && this.advertised.get(item.id) === actions.join(',')) continue
      if (warning) item.warning = warning
      this.emit(item)
    }
  }

  /** The post-arm screen changed before any PTY write. Keep this very ID. */
  private deferred(item: Submission): void {
    if (final(item) || this.retired || !['sending', 'fallback'].includes(item.state)) return
    untrackTerminalCommand(this.session, item.id)
    this.awaiting = this.awaiting.filter((wait) => wait.item !== item)
    if (this.dispatching === item.id) this.dispatching = undefined
    item.state = 'queued'
    item.acceptedAt = undefined
    item.dialogEpoch = this.dialogEpoch()
    item.warning = this.mod.promptWait?.(this.handOffAt)
    this.emit(item)
    this.changed()
  }

  /** PTY loss has a final outcome too; late transport callbacks become inert. */
  close(): void {
    this.disarm()
    this.offActivity?.()
    if (this.retired) return
    // The rows the CLI stored decide about what it was handed: a message without one never joined the chat.
    this.draining = true
    const stored = this.mod.storesPrompts && storedRowsSince(this.session, this.awaiting[0]?.since)
    if (stored) this.transcript(stored)
    const untaken = new Set(stored ? this.awaiting.map((wait) => wait.item) : [])
    this.capable = false
    closeTerminalCommands(this.session)
    for (const item of this.items.values()) {
      if (final(item)) continue
      untrackTerminalCommand(this.session, item.id)
      releasePrepared(item)
      const withdrawn = item.state === 'sending' && this.mod.withdrawSubmission(item.id)
      if (item.state === 'queued' || withdrawn || untaken.has(item)) this.refuse(item, SESSION_ENDED)
      else this.unconfirm(item, 'Session ended before delivery was confirmed.')
    }
    this.retired = true
    this.dispatching = undefined
    this.awaiting = []
  }

  /** The text is now the CLI's: its next stored prompt row with that text is its receipt. */
  private handedOff(item: Submission): void {
    this.awaiting.push({ item, since: Date.now() })
  }

  /** Newly appended transcript records. Each prompt row is the receipt of the earliest handed-off text
   * it stores; console-typed rows store none. Console edits of the native queue disable receipts first. */
  transcript(entries: readonly JsonlEntry[]): void {
    if (!this.awaiting.length) return
    const pending = this.awaiting.map(({ item, since }) => ({
      id: item.id,
      content: item.text,
      afterOrd: -1,
      enqueuedAt: 0,
      notBefore: since,
      engine: this.session.engine,
      requireUuid: true,
    }))
    for (const { item: matched, entry } of matchSubmissionQueue(pending, entries, this.matchedRows)) {
      const index = this.awaiting.findIndex((wait) => wait.item.id === matched.id)
      if (index < 0 || !entry.uuid) continue
      const [{ item }] = this.awaiting.splice(index, 1) as [Awaiting]
      this.matchedRows.add(`uuid:${entry.uuid}`)
      this.read(item, entry.uuid)
    }
  }

  private read(item: Submission, uuid: string): void {
    if (!this.capable || final(item) || this.items.get(item.id) !== item) return
    this.consumeAccepted(item)
    item.state = 'read'
    item.uuid = uuid
    if (this.dispatching === item.id) this.dispatching = undefined
    this.emit(item)
    this.changed()
  }

  /** A submission the CLI has not read yet: the session still owes it a turn. */
  pending(): boolean {
    for (const item of this.items.values()) if (!final(item)) return true
    return false
  }

  /** Every id still tracked; a client drops pending receipts missing from it. */
  ids(): string[] {
    return [...this.items.keys()]
  }

  replayId(id: string): boolean {
    const item = this.items.get(id)
    if (!item) return false
    this.emit(item, true)
    return true
  }

  /** Freeze before PTY destruction. Only these IDs can move automatically to
   * another CLI; native/claimed submits require the user's delivery decision. */
  handoff(): string[] {
    this.disarm()
    this.offActivity?.()
    this.capable = false
    const safe: string[] = []
    for (const item of this.items.values()) {
      if (item.state === 'queued' || (item.state === 'sending' && this.mod.withdrawSubmission(item.id))) {
        safe.push(item.id)
        item.state = 'cancelled'
      }
    }
    this.dispatching = undefined
    return safe
  }

  /** Engine switch: messages this CLI never got move to the joining engine (in order), ones it got
   * but did not confirm go back to the user. Then this queue reports nothing: the joining session
   * owns these ids, and a late ack or exit of this CLI would contradict what that one reports. */
  retire(): { moved: CarriedSubmission[]; returned: CarriedSubmission[] } {
    const moved = new Set(this.handoff())
    const out = { moved: [] as CarriedSubmission[], returned: [] as CarriedSubmission[] }
    for (const item of this.items.values()) {
      const carried = { id: item.id, text: item.userText, createdAt: item.createdAt }
      if (moved.has(item.id)) out.moved.push(carried)
      else if (!final(item)) out.returned.push(carried)
      untrackTerminalCommand(this.session, item.id)
    }
    this.retired = true
    this.items.clear()
    this.awaiting = []
    this.matchedRows.clear()
    return out
  }

  submit(id: string, text: string, userText = text, prepare?: PrepareSubmission): boolean {
    if (!id || id.length > 128) return false
    const existing = this.items.get(id)
    if (existing) {
      this.emit(existing, true)
      return true
    }
    // A queue that holds every message never hands one to the terminal
    // instead: it refuses with the reason, and the client gets the text back.
    const refuse = (warning: string) => {
      if (!this.mod.holdsWhileBusy) return false
      this.emit({ id, text, userText, state: 'cancelled', rejected: true, warning, createdAt: Date.now() })
      return true
    }
    if (Buffer.byteLength(text) > 131_072) return refuse('Not sent: the message is too long for the terminal.')
    if (!this.capable || this.session.state !== 'running' || (!this.mod.holdsWhileBusy && !this.mod.healthy()))
      return refuse('Not sent: the CLI is not running.')
    if ([...this.items.values()].filter((i) => i.state === 'queued').length >= 64)
      return refuse('Not sent: 64 messages already wait for the CLI.')
    // Retain a bounded receipt window for reconnect/repeated frames.
    if (this.items.size >= 256) {
      for (const [key, item] of this.items) {
        if (final(item) && !this.awaiting.some((wait) => wait.item === item)) {
          this.items.delete(key)
          forgetQueueReceipt(this.session, key)
          break
        }
      }
      if (this.items.size >= 256) return refuse('Not sent: too many messages wait for their receipts.')
    }
    const item: Submission = { id, text, userText, prepare, state: 'queued', createdAt: Date.now() }
    this.items.set(id, item)
    this.emit(item)
    this.drain()
    this.arm()
    return true
  }

  /** Runs a client's action; a reason when it cannot (the socket answers it). */
  action(id: string, action: string): string | undefined {
    try {
      return this.act(id, action) || undefined
    } finally {
      this.arm()
    }
  }

  private act(id: string, action: string): string | void {
    if (action === 'steer') action = 'push' // an older client's name for Send now
    const item = this.items.get(id)
    if (!item) return notWaiting()
    if (action === 'dismiss' && item.state === 'uncertain') {
      // Close the receipt, not the CLI delivery; the outcome stays in the replay window so every view agrees.
      item.state = 'cancelled'
      item.committed = true
      item.warning = undefined
      item.dialogEpoch = undefined
      this.awaiting = this.awaiting.filter((wait) => wait.item !== item)
      untrackTerminalCommand(this.session, item.id)
      this.emit(item)
    } else if (action === 'cancel' && item.state === 'queued') {
      releasePrepared(item)
      item.state = 'cancelled'
      this.emit(item)
    } else if (action === 'push' && item.state === 'queued') {
      if (this.busy()) {
        if (!this.offers(item, 'push')) return this.notTaken(item, 'push')
        item.steer = true
      }
      item.prioritized = true
      this.drain()
    } else if (action === 'interrupt' && ['queued', 'native'].includes(item.state)) {
      const queued = item.state === 'queued'
      if (queued) item.prioritized = true
      const owned = sessionInputPanelOpen(this.session) || !!this.session.pendingElicitations?.size
      const again = queued && !owned && this.busy() && this.justInterrupted()
      if (again || (!owned && this.abort())) {
        if (queued) item.interrupt = true
        item.warning = again ? (this.mod.promptWait?.(this.handOffAt) ?? INTERRUPTED) : INTERRUPTING
        this.emit(item)
      } else if (queued) {
        this.drain()
        if (this.items.get(id)?.state === 'queued') this.notTaken(item, 'interrupt')
      }
      // Native CLI owns an already-handed-off message across abort. Resubmitting duplicates it.
    } else if (action !== 'dismiss') return notWaiting(item.state)
  }

  /** Escape: every message no engine has taken comes back once, as a refusal its sending view
   *  returns to its draft. One handed to the CLI (sending, native, fallback) keeps its receipt. */
  returnQueued(warning = RETURNED_BY_ESCAPE): string[] {
    const returned: string[] = []
    for (const item of this.items.values()) {
      if (item.state !== 'queued' || final(item)) continue
      releasePrepared(item)
      this.refuse(item, warning)
      returned.push(item.id)
    }
    this.arm()
    return returned
  }

  private offers(item: Submission, action: 'push'): boolean {
    return submissionActions(this.session, item, this.mod, true, this.dispatching).includes(action)
  }

  /** An action that cannot run now: the row says why (its wait reason, if any), with the actions that work now. */
  private notTaken(item: Submission, action: string): void {
    item.warning ||= actionNotTaken(action, this.busy(), this.mod.steerWait?.())
    this.emit(item)
  }

  /** The one refusal of a message no engine has taken: it goes back to its sender. */
  private refuse(item: Submission, warning: string): void {
    item.state = 'cancelled'
    item.rejected = true
    item.warning = warning
    this.emit(item)
  }

  /** The CLI may have it: never sent again by itself; the transcript settles it, or the user retries or dismisses. */
  private unconfirm(item: Submission, warning: string): void {
    item.state = 'uncertain'
    item.warning = warning
    this.emit(item)
  }

  disableReceipts(): void {
    if (!this.capable) return
    this.capable = false
    this.uncertain()
    sendToClient(this.session.ws, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: '',
      capable: false,
      warning: 'Native queue edited in the console; delivery receipts are disabled until a new CLI session.',
    })
  }

  rawInput(data: string): void {
    if (isTerminalResponseInput(data)) return
    // Bridge holds its messages outside the CLI's queue: console keys (Ctrl+C, agy /rewind arrows)
    // cannot reorder them, and a draft they leave holds the next delivery (rawInputDirty).
    if (this.mod.holdsWhileBusy) return
    const nativeQueue = [...this.items.values()].some((item) => item.state === 'native')
    // Idle history/picker navigation (also a chat command's picker) cannot edit a queued message.
    if ((nativeQueue && /\x1b(?:\[A|OA)/.test(data)) || this.dispatching) this.disableReceipts()
  }

  uncertain(submissionId?: string): void {
    for (const item of this.items.values()) {
      if (submissionId !== undefined && item.id !== submissionId) continue
      if (final(item) || (item.state !== 'native' && item.id !== this.dispatching)) continue
      untrackTerminalCommand(this.session, item.id)
      releasePrepared(item)
      this.unconfirm(item, 'Delivery could not be confirmed. Check the transcript before resending.')
    }
    if (submissionId === undefined || this.dispatching === submissionId) this.dispatching = undefined
    this.arm()
  }

  private fallback(item: Submission): void {
    if (final(item) || item.acceptedAt !== undefined || item.terminalStarted || this.retired) return
    if (this.mod.holdsWhileBusy) {
      this.dropped(item, 'Not sent: CLI delivery is unavailable. No terminal fallback was attempted.')
      return
    }
    item.terminalStarted = true
    item.state = 'fallback'
    item.warning = 'Bridge mod unavailable; using native terminal delivery.'
    this.emit(item)
    this.dispatching = item.id
    submitCoordinatedText(this.session, item.text, (sent, boundary) => {
      if (sent) this.accepted(item, true, boundary)
      else if (!sessionInputAllowed(this.session)) this.deferred(item)
      else this.dropped(item)
    })
  }

  private consumeAccepted(item: Submission): void {
    const accepted = item.accepted
    item.accepted = undefined
    accepted?.()
  }

  private accepted(item: Submission, terminal = false, boundary?: InputSurface): void {
    try {
      this.acceptOnce(item, terminal, boundary)
    } finally {
      this.changed()
    }
  }

  private acceptOnce(item: Submission, terminal = false, boundary?: InputSurface): void {
    if (final(item) || item.acceptedAt !== undefined || this.retired) return
    item.acceptedAt = Date.now()
    const command = TERMINAL_COMMAND.test(item.userText)
    // Prompt-tracked deliveries keep turn context until the transcript confirms receipt, so a retry
    // resends the same package. Terminal fallback and slash commands have no read receipt: consumed now.
    if (terminal || command) this.consumeAccepted(item)
    if (!command) terminalTextDelivered(this.session)
    if (command) {
      item.state = 'fallback'
      let settled = false
      trackTerminalCommand(
        this.session,
        item.id,
        item.userText,
        item.createdAt,
        (outcome) => {
          settled = true
          if (this.retired) return
          // This queue owns the final outcome and its replay retention.
          if ('committed' in outcome) {
            item.committed = true
            item.warning = undefined
          } else if ('state' in outcome) {
            item.state = outcome.state
            item.warning = outcome.warning
          } else {
            item.state = 'cancelled'
            item.rejected = 'rejected' in outcome || undefined
            item.warning = 'warning' in outcome ? outcome.warning : undefined
          }
          if (this.dispatching === item.id) this.dispatching = undefined
          this.awaiting = this.awaiting.filter((wait) => wait.item !== item)
          this.emit(item)
          // Finish removing the command's receipt before another command can own it.
          queueMicrotask(() => this.changed())
        },
        (warning) => {
          if (item.warning === warning) return
          item.warning = warning
          this.emit(item)
        },
        boundary,
      )
      if (settled) return
      if (!sessionStartCommand(item.userText, this.session)) item.committed = true
      if (this.dispatching === item.id) this.dispatching = undefined
      this.emit(item)
    } else if (terminal) {
      item.state = 'fallback'
      item.committed = true
      if (this.dispatching === item.id) this.dispatching = undefined
      this.emit(item)
    }
  }

  changed(): void {
    this.drain()
  }

  private drain(): void {
    if (this.retired || !this.capable) return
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
      } while (this.owed && !this.retired && this.session.state === 'running')
    } finally {
      this.draining = false
      this.arm()
    }
  }

  private drainOnce(): void {
    this.refreshDialog()
    const sent = this.dispatching === undefined ? undefined : this.items.get(this.dispatching)
    if (
      sent &&
      !final(sent) &&
      sent.acceptedAt === undefined &&
      Date.now() - Math.max(this.handOffAt, this.mod.progressAt?.(sent.id) ?? 0) > 30_000 &&
      !this.busy()
    ) {
      releasePrepared(sent)
      untrackTerminalCommand(this.session, sent.id)
      this.dispatching = undefined
      this.unconfirm(sent, 'The CLI did not confirm delivery. Check the transcript before resending.')
    }
    const accepted = sent?.state === 'sending' && sent.acceptedAt !== undefined ? sent : undefined
    if (accepted && this.busy()) accepted.idleSince = undefined
    else if (
      accepted &&
      Date.now() - (accepted.idleSince ??= Date.now()) > UNMATCHED_MS &&
      (this.session.jsonlWatcher?.readSince?.(accepted.idleSince) ?? true)
    ) {
      if (this.mod.takeBack?.())
        return this.dropped(accepted, 'Not sent: the turn ended before this message joined it.')
      releasePrepared(accepted)
      this.dispatching = undefined
      this.unconfirm(accepted, 'Delivery could not be confirmed. Check the transcript before resending.')
    }
    const queued = [...this.items.values()].filter((i) => i.state === 'queued')
    const item = queued.find((i) => i.steer) ?? queued.find((i) => i.prioritized) ?? queued[0]
    if (!item) return
    if (!item.steer && this.busy() && mayCutIn(item) && cutInByDefault() && this.offers(item, 'push')) item.steer = true
    // A CLI that never showed its first prompt holds nothing for good (launch-phase.ts).
    const refusal = launchRefusal(this.session) ?? terminalCommandAdmission(this.session, item.userText)
    if (refusal) return this.refuse(item, refusal)
    const wait = (warning: string) => {
      if (item.warning === warning) return
      item.warning = logSubmissionHold(this.session, item.id, warning, this.handOffAt)
      this.emit(item)
    }
    if (this.mod.holdsWhileBusy) {
      if (!this.mod.healthy()) {
        const silent = Date.now() - (item.transportWaitSince ??= Date.now())
        if (silent >= 30_000)
          this.refuse(
            item,
            'Not sent: the CLI delivery connection did not become ready. Try again after it reconnects.',
          )
        else if (silent >= LINK_NOTICE_MS) wait('Waiting for the CLI delivery connection to become ready.')
        return
      }
      item.transportWaitSince = undefined
    }
    const input = getSessionInputSnapshot(this.session)
    if (input.activeKind === 'preparation') return wait('Waiting for the CLI to finish starting up.')
    if (sessionInputPanelOpen(this.session) || this.session.pendingElicitations?.size) {
      wait('The native console picker owns input; close it before sending.')
      return
    }
    const steering = !!item.steer && this.busy() && !!this.mod.steer
    if (steering) {
      const why = this.mod.steerWait?.()
      if (why) {
        wait(why)
        return
      }
    }
    if (this.mod.holdsWhileBusy && !steering) {
      // Queued until the turn (or its interruption) ends and the prompt takes a line again: then at once.
      const now = Date.now()
      const notReady = this.mod.promptWait?.(this.handOffAt)
      if (this.busy()) {
        if (notReady) wait(notReady)
        // A turn status that outlives the prompt's return is stuck: say so.
        this.promptBackSince = this.mod.promptWait && !notReady ? (this.promptBackSince ?? now) : undefined
        // The prompt's own wait starts when the turn has ended.
        this.promptWaitSince = undefined
        if (this.promptBackSince !== undefined && now - this.promptBackSince >= STUCK_TURN_MS)
          wait('The CLI shows its prompt but still reports a running turn. Stop the turn or cancel this message.')
        return
      }
      this.promptBackSince = undefined
      // A message in flight waits for its own receipt below.
      if (notReady && !this.dispatching) {
        // Not on every hand-off's short wait: only a prompt that stays away.
        this.promptWaitSince ??= now
        if (now - this.promptWaitSince >= PROMPT_NOTICE_MS) wait(notReady)
        return
      }
      this.promptWaitSince = undefined
    }
    if (hasPendingTerminalCommand(this.session)) {
      wait('Waiting for the CLI to finish the previous command.')
      return
    }
    if (this.dispatching) {
      wait('Waiting for the CLI to confirm an earlier message. Check its delivery status in the chat.')
      return
    }
    if (input.rawInputDirty) {
      wait('The terminal composer has a draft. Clear or send it before delivering this message.')
      return
    }
    // Pending maintenance waits for idle; user input must not wait behind it
    // during a long turn. The coordinator still serializes active transactions.
    if (input.activeKind || input.queuedSubmissions) {
      wait('Waiting for the current terminal input transaction to finish.')
      return
    }
    if (item.interrupt && this.busy()) {
      wait('Waiting for the CLI to finish interrupting the current turn.')
      return
    }
    if (item.prepare) {
      const prepared = item.prepare()
      if (Buffer.byteLength(prepared.text) > 131_072)
        return this.refuse(item, 'Not sent: the message with its history is too long for the terminal.')
      item.text = prepared.text
      item.accepted = prepared.accepted
      item.released = prepared.released
      item.prepare = undefined
    }
    if (!this.capable || !this.mod.healthy()) {
      this.fallback(item)
      return
    }
    // A slash command stores no prompt row to match: it stays 'sending' until the terminal accepts it
    // (accepted() moves it to 'fallback' and commits a non-tracked command at once).
    const command = TERMINAL_COMMAND.test(item.userText)
    this.dispatching = item.id
    item.state = 'sending'
    item.cutIn = steering || undefined
    item.warning = undefined
    this.emit(item)
    if (steering || !this.busy()) {
      this.handOffAt = Date.now()
      if (!command) this.handedOff(item)
      const accepted = (boundary?: InputSurface) => {
        this.accepted(item, false, boundary)
      }
      if (steering) {
        // The coordinator owns paste + the driver's immediate-submit key as
        // one transaction. Only a native prompt row marks this message read.
        if (!this.mod.steer!(item.text, accepted, () => this.dropped(item), item.id))
          this.dropped(item, 'Not sent: the CLI could not accept the immediate clarification.')
        return
      }
      // Only a transport that can drop a text before the CLI got it reports so.
      if (
        !this.mod.submit(
          item.text,
          () => this.fallback(item),
          item.id,
          accepted,
          () => this.dropped(item),
          item.userText,
          () => this.deferred(item),
        )
      )
        this.fallback(item)
    } else if (
      !this.mod.arm(
        item.id,
        () => {
          if (!this.capable || !['sending', 'fallback'].includes(item.state)) {
            this.mod.arm(
              '',
              () => {},
              () => {},
            )
            return
          }
          // Recheck after the handshake: console input may have arrived while it was in flight.
          if (this.dialogEpoch()) {
            this.deferred(item)
            return
          }
          const now = getSessionInputSnapshot(this.session)
          if (now.rawInputDirty || now.activeKind || now.queuedSubmissions) {
            this.mod.arm(
              '',
              () => {},
              () => {},
            )
            this.dropped(item, 'Not sent: terminal input changed before delivery. Check the console before resending.')
            return
          }
          submitCoordinatedText(
            this.session,
            item.text,
            (sent, boundary) => {
              if (final(item) || this.retired) return
              if (!sent) {
                if (!sessionInputAllowed(this.session)) this.deferred(item)
                else this.dropped(item)
                return
              }
              this.accepted(item, false, boundary)
              if (!command) {
                item.state = 'native'
                this.emit(item)
                this.handedOff(item)
              }
              if (this.dispatching === item.id) this.dispatching = undefined
            },
            undefined,
            () => !this.dialogEpoch(),
          )
        },
        () => this.fallback(item),
      )
    )
      this.fallback(item)
  }
}
