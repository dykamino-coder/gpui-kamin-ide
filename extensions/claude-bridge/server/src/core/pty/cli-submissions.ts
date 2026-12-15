// Client IDs follow native queue deliveries; the stored prompt row in the transcript is the read receipt.
import type { PtySession } from '../types/pty'
import {
  getSessionInputSnapshot,
  isTerminalResponseInput,
  sessionInputPanelOpen,
  submitCoordinatedText,
  sessionInputAllowed,
} from './session-input-coordinator'
import { sendToClient } from './session-io'
import { launchRefusal } from './launch-phase'
import { forgetQueueReceipt, publishSubmission, retainQueueReceipts } from './submission-receipts'
import { normalizePrompt, promptRow, storesPrompt } from './transcript-prompts'
import {
  closeTerminalCommands,
  hasPendingTerminalCommand,
  sessionStartCommand,
  trackTerminalCommand,
  terminalCommandAdmission,
  terminalTextDelivered,
  untrackTerminalCommand,
} from './terminal-command-receipts'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import type { InputSurface } from './terminal-input-screen'

type State = 'queued' | 'sending' | 'native' | 'read' | 'cancelled' | 'uncertain' | 'fallback'
export type PrepareSubmission = () => { text: string; accepted: () => void; released?: () => void }
interface Submission {
  id: string
  /** What the CLI gets and stores in its prompt row (may carry a context block). */
  text: string
  /** What the user wrote: the receipt text, the client's submission identity. */
  userText: string
  state: State
  uuid?: string
  warning?: string
  dialogEpoch?: string
  interrupt?: boolean
  steer?: boolean
  /** Promoted by explicit Send now / Interrupt and send action. */
  prioritized?: boolean
  /** Not sent: the client puts the text back into its input. */
  rejected?: boolean
  /** Server time of acceptance: lets a client settle a lost receipt from the transcript. */
  createdAt: number
  /** Server time the mod reported the CLI accepted an idle submit. */
  acceptedAt?: number
  prepare?: PrepareSubmission
  accepted?: () => void
  released?: () => void
  committed?: boolean
  terminalStarted?: boolean
  transportWaitSince?: number
}

function final(item: Submission): boolean {
  return !!(item.committed || item.rejected || ['read', 'cancelled', 'uncertain'].includes(item.state))
}

/** A submission an engine switch takes from the leaving CLI. */
export interface CarriedSubmission {
  id: string
  /** What the user wrote (the joining engine adds its own context). */
  text: string
  createdAt: number
}

/** How a submission reaches the CLI: its mod (cli-mod-transport.ts), or the
 *  terminal for a CLI without one (terminal-delivery.ts). */
export interface SubmissionTransport {
  healthy(): boolean
  /** `dropped`: the text never reached the CLI (a transport that knows it). */
  submit(
    text: string,
    fallback: () => void,
    submissionId?: string,
    accepted?: (boundary?: InputSurface) => void,
    dropped?: () => void,
    userText?: string,
    deferred?: () => void,
  ): boolean
  arm(submissionId: string, accepted: () => void, fallback: () => void): boolean
  withdrawSubmission(submissionId: string): boolean
  /** The CLI's own queue cannot be addressed by id: a message stays with
   *  Bridge, queued, while a turn runs and goes when the CLI is idle again. */
  readonly holdsWhileBusy?: boolean
  /** Why the CLI's prompt does not take a line now (a picker or panel is
   *  open), or has not shown again since the hand-off at `since`. */
  readonly promptWait?: (since: number) => string | undefined
  /** Native immediate submission during a turn, retaining the same prompt-row receipt. */
  readonly steer?: (text: string, accepted: () => void, dropped: () => void) => boolean
  readonly steerWait?: () => string | undefined
  /** Last confirmed progress of this particular delivery, not a heartbeat. */
  progressAt?(submissionId: string): number | undefined
}

/** A text handed to the CLI whose stored prompt row is not seen yet. */
interface Awaiting {
  item: Submission
  normalized: string
  /** Server time the text went to the CLI; an older row cannot store it. */
  since: number
}

/** Rows written up to this long before hand-off still count: the CLI and the
 * server round the same instant independently (the clients use the same margin). */
const CLOCK_MARGIN_MS = 2000
/** An accepted idle submit whose prompt row has not appeared this long after
 * the CLI went idle again is reported unconfirmed instead of blocking the queue. */
const UNMATCHED_MS = 5000
/** A prompt that stays away this long gets the driver's reason in the chat. */
const PROMPT_NOTICE_MS = 1500
/** A turn status this long past the prompt's return is reported stuck. */
const STUCK_TURN_MS = 30_000
/** A slash command, not a path line such as `/home/me/shot.png`. */
const SLASH_COMMAND = TERMINAL_COMMAND
export const RETURNED_BY_ESCAPE = 'Returned to your input: Escape stopped the turn before this message was sent.'

export class CliSubmissions {
  capable = true
  private items = new Map<string, Submission>()
  private dispatching: string | undefined
  /** When the last message went to the CLI (a queue that holds while busy). */
  private handOffAt = 0
  private promptWaitSince: number | undefined
  private promptBackSince: number | undefined
  /** Runs only while a message is on its way (arm): an idle chat, however
   *  many finished messages it remembers, wakes nothing. */
  private timer: ReturnType<typeof setInterval> | undefined
  /** In hand-off order, which is the order the CLI stores them in. */
  private awaiting: Awaiting[] = []
  /** Rows already matched: a range the watcher re-reads must not match twice. */
  private matchedRows = new Set<string>()
  /** The chat moved to another engine (retire). */
  private retired = false

  constructor(
    private session: PtySession,
    private mod: SubmissionTransport,
    private busy: () => boolean,
    private abort: () => boolean,
    private dialogEpoch: () => string | undefined = () => undefined,
  ) {
    retainQueueReceipts(session, (id) => this.items.has(id))
  }

  /** Delivery depends on the CLI's readiness, which has no change signal, so
   *  it is polled, but only between a message's arrival and its final outcome. */
  private arm(): void {
    if (this.timer || this.retired || !this.pending()) return
    this.timer = setInterval(() => {
      if (this.session.state !== 'running') {
        this.close()
        return
      }
      this.drain()
      if (!this.pending()) this.disarm()
    }, 100)
    this.timer.unref()
  }

  private disarm(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  private emit(item: Submission, snapshot = false): void {
    if (this.retired) return
    publishSubmission(this.session, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: item.id,
      text: item.userText,
      state: item.state,
      uuid: item.uuid,
      cancelable: item.state === 'queued',
      warning: item.warning,
      dialogEpoch: !final(item) ? item.dialogEpoch : undefined,
      ...(item.rejected ? { rejected: true } : {}),
      ...(item.committed ? { committed: true } : {}),
      createdAt: item.createdAt,
      ...(snapshot ? { snapshot: true } : {}),
    })
  }

  private releasePrepared(item: Submission): void {
    const released = item.released
    item.released = undefined
    released?.()
  }

  /** The transport dropped the text before it reached the CLI (a Ctrl+C while
   *  it waited for the prompt): it was not sent, so it goes back to the user. */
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
    this.releasePrepared(item)
    this.refuse(item, reason)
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
      if (item.dialogEpoch === epoch && !warning) continue
      item.dialogEpoch = epoch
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
  }

  /** PTY loss has a final outcome too; late transport callbacks become inert. */
  close(): void {
    this.disarm()
    this.capable = false
    if (this.retired) return
    closeTerminalCommands(this.session)
    for (const item of this.items.values()) {
      if (final(item)) continue
      untrackTerminalCommand(this.session, item.id)
      const notSent = item.state === 'queued' || (item.state === 'sending' && this.mod.withdrawSubmission(item.id))
      this.releasePrepared(item)
      item.state = notSent ? 'cancelled' : 'uncertain'
      item.rejected = notSent || undefined
      item.warning = 'Session ended before delivery was confirmed.'
      this.emit(item)
    }
    this.retired = true
    this.dispatching = undefined
    this.awaiting = []
  }

  /** The text is now the CLI's: its next stored prompt row with that text is its receipt. */
  private handedOff(item: Submission): void {
    this.awaiting.push({ item, normalized: normalizePrompt(item.text), since: Date.now() })
  }

  /** Newly appended transcript records. Each prompt row is the receipt of the
   * earliest handed-off text it stores; rows typed in the console store none
   * and are skipped. Console edits of the native queue disable receipts
   * (rawInput) before they could reorder rows. */
  transcript(entries: readonly JsonlEntry[]): void {
    if (!this.awaiting.length) return
    for (const entry of entries) {
      const row = promptRow(entry)
      if (!row || this.matchedRows.has(row.uuid)) continue
      const index = this.awaiting.findIndex(
        (wait) => !(row.at < wait.since - CLOCK_MARGIN_MS) && storesPrompt(row, wait.normalized),
      )
      if (index < 0) continue
      const [{ item }] = this.awaiting.splice(index, 1) as [Awaiting]
      if (this.matchedRows.size >= 512) this.matchedRows.clear()
      this.matchedRows.add(row.uuid)
      this.read(item, row.uuid)
      if (!this.awaiting.length) return
    }
  }

  private read(item: Submission, uuid: string): void {
    if (!this.capable || final(item) || this.items.get(item.id) !== item) return
    this.consumeAccepted(item)
    item.state = 'read'
    item.uuid = uuid
    if (this.dispatching === item.id) this.dispatching = undefined
    this.emit(item)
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

  /** Engine switch: this CLI goes away with whatever it holds. Messages it
   * never got move to the joining engine (in order); messages it got but did
   * not confirm go back to the user. From here on this queue reports nothing:
   * the joining session owns these ids, and a late ack of this CLI (its mod
   * accepting an armed submit, its exit marking items uncertain) would
   * contradict what the joining one reports. */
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

  action(id: string, action: string): void {
    const item = this.items.get(id)
    if (!item) return
    if (action === 'dismiss' && item.state === 'uncertain') {
      // Close the receipt, not the CLI delivery. Keep this terminal outcome in
      // the server replay window so every attached/reconnecting view agrees.
      item.state = 'cancelled'
      item.committed = true
      item.warning = undefined
      item.dialogEpoch = undefined
      this.awaiting = this.awaiting.filter((wait) => wait.item !== item)
      untrackTerminalCommand(this.session, item.id)
      this.emit(item)
    } else if (action === 'cancel' && item.state === 'queued') {
      this.releasePrepared(item)
      item.state = 'cancelled'
      this.emit(item)
    } else if (action === 'steer' && item.state === 'queued') {
      if (!this.mod.steer || SLASH_COMMAND.test(item.userText)) {
        item.warning = 'Immediate clarification is unavailable for this message; it remains queued for the next turn.'
        this.emit(item)
        return
      }
      item.steer = true
      this.drain()
    } else if (action === 'push') {
      if (item.state === 'queued') item.prioritized = true
      this.drain()
      if (item.state === 'queued' && this.mod.holdsWhileBusy && this.busy() && !item.warning) {
        item.warning = 'Waiting for the current turn to finish; use Interrupt and send to run now.'
        this.emit(item)
      }
    } else if (action === 'interrupt' && ['queued', 'native'].includes(item.state)) {
      if (item.state === 'queued') item.prioritized = true
      if (sessionInputPanelOpen(this.session)) {
        this.drain()
        return
      }
      if (this.abort()) {
        if (item.state === 'queued') {
          item.interrupt = true
          item.warning = 'Interrupting the current turn before delivering this message.'
          this.emit(item)
        }
      } else if (item.state === 'queued') {
        this.drain()
      }
      // Native CLI owns an already-handed-off message across abort. Resubmitting duplicates it.
    }
  }

  /** Escape: the user takes back every message no engine has taken yet. Each
   *  comes back once, as a refusal whose sending view returns its own draft;
   *  none of them is sent when the turn ends. A message already handed to the
   *  CLI (sending, native, fallback) is the CLI's and keeps its own receipt. */
  returnQueued(warning = RETURNED_BY_ESCAPE): string[] {
    const returned: string[] = []
    for (const item of this.items.values()) {
      if (item.state !== 'queued' || final(item)) continue
      this.releasePrepared(item)
      this.refuse(item, warning)
      returned.push(item.id)
    }
    return returned
  }

  /** The one refusal of a message no engine has taken: it goes back to its sender. */
  private refuse(item: Submission, warning: string): void {
    item.state = 'cancelled'
    item.rejected = true
    item.warning = warning
    this.emit(item)
  }

  /** The CLI may or may not have it: never sent again by itself, the
   *  transcript settles it or the user retries or dismisses it. */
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
    // Bridge holds its messages outside the CLI's own queue: keys typed in the
    // console (Stop's Ctrl+C, arrows in agy's /rewind picker) cannot reorder
    // them, and a draft they leave holds the next delivery (rawInputDirty).
    if (this.mod.holdsWhileBusy) return
    const nativeQueue = [...this.items.values()].some((item) => item.state === 'native')
    // History/picker navigation at idle cannot edit a queued message. This also
    // covers a picker opened by a chat command, whose receipt is command-owned.
    if ((nativeQueue && /\x1b(?:\[A|OA)/.test(data)) || this.dispatching) this.disableReceipts()
  }

  uncertain(submissionId?: string): void {
    for (const item of this.items.values()) {
      if (submissionId !== undefined && item.id !== submissionId) continue
      if (final(item) || (item.state !== 'native' && item.id !== this.dispatching)) continue
      untrackTerminalCommand(this.session, item.id)
      this.releasePrepared(item)
      this.unconfirm(item, 'Delivery could not be confirmed. Check the transcript before resending.')
    }
    if (submissionId === undefined || this.dispatching === submissionId) this.dispatching = undefined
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
    if (final(item) || item.acceptedAt !== undefined || this.retired) return
    item.acceptedAt = Date.now()
    const command = SLASH_COMMAND.test(item.userText)
    // Prompt-tracked deliveries keep turn context until the CLI's transcript
    // confirms receipt (`read`), so a retry after disconnect/restart resends
    // the exact same (text, context) package. Terminal fallback and slash
    // commands have no prompt-row read receipt, so they consume on acceptance.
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

  private drain(): void {
    this.refreshDialog()
    const sent = this.dispatching === undefined ? undefined : this.items.get(this.dispatching)
    if (
      sent &&
      !final(sent) &&
      sent.acceptedAt === undefined &&
      Date.now() - Math.max(this.handOffAt, this.mod.progressAt?.(sent.id) ?? 0) > 30_000 &&
      !this.busy()
    ) {
      this.releasePrepared(sent)
      untrackTerminalCommand(this.session, sent.id)
      this.dispatching = undefined
      this.unconfirm(sent, 'The CLI did not confirm delivery. Check the transcript before resending.')
    }
    if (
      sent?.state === 'sending' &&
      sent.acceptedAt !== undefined &&
      Date.now() - sent.acceptedAt > UNMATCHED_MS &&
      !this.busy()
    ) {
      this.releasePrepared(sent)
      this.dispatching = undefined
      this.unconfirm(sent, 'Delivery could not be confirmed. Check the transcript before resending.')
    }
    const queued = [...this.items.values()].filter((i) => i.state === 'queued')
    const item = queued.find((i) => i.steer) ?? queued.find((i) => i.prioritized) ?? queued[0]
    if (!item) return
    // A CLI that never showed its first prompt holds nothing for good (launch-phase.ts).
    const refusal = launchRefusal(this.session) ?? terminalCommandAdmission(this.session, item.userText)
    if (refusal) return this.refuse(item, refusal)
    const wait = (warning: string) => {
      if (item.warning === warning) return
      item.warning = warning
      this.emit(item)
    }
    if (this.mod.holdsWhileBusy) {
      if (!this.mod.healthy()) {
        item.transportWaitSince ??= Date.now()
        if (Date.now() - item.transportWaitSince >= 30_000)
          this.refuse(
            item,
            'Not sent: the CLI delivery connection did not become ready. Try again after it reconnects.',
          )
        else wait('Waiting for the CLI delivery connection to become ready.')
        return
      }
      item.transportWaitSince = undefined
    }
    const input = getSessionInputSnapshot(this.session)
    if (input.activeKind === 'preparation') {
      wait('Waiting for the CLI to finish starting up.')
      return
    }
    if (sessionInputPanelOpen(this.session)) {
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
      // Queued until the turn ends, or its interruption does, and the CLI's
      // prompt takes a line again (no picker or panel): then at once.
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
    // A slash command stores no prompt row to match: keep it in 'sending'
    // until the terminal actually accepts it (accepted() transitions to
    // 'fallback' and immediately commits non-tracked commands).
    const command = SLASH_COMMAND.test(item.userText)
    this.dispatching = item.id
    item.state = 'sending'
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
        if (!this.mod.steer!(item.text, accepted, () => this.dropped(item)))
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
