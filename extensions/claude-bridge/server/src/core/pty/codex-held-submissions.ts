// A ChatGPT message sent while a turn runs waits for the turn's end, as a
// Claude or Antigravity message does (cli-submissions.ts): each then runs as
// its own turn, in order. Send now (the push action) hands one into the running
// turn at once instead: codex's turn/steer, which CodexAgentSession.send uses
// for a message that arrives during a turn. Escape returns what still waits.
// By default (submission-cut-in.ts) a waiting message goes in without a click
// the moment the running turn can take it.
import { publishSubmission } from './submission-receipts'
import { RETURNED_BY_CANCEL, RETURNED_BY_ESCAPE } from './cli-submission-requests'
import { SESSION_ENDED, type CarriedSubmission, type PrepareSubmission } from './cli-submission-state'
import { CodexSteers } from './codex-steered-submissions'
import type { PtySession } from '../types/pty'
import { deferUntilConfigured } from './session-configuration-gate'
import type { SubmissionAction } from '@kamin/bridge-submissions'
import { onInputActivity } from './input-activity'
import {
  INTERRUPTING,
  actionNotTaken,
  cutInByDefault,
  mayCutIn,
  waitsForTurn,
  notWaiting,
  steerRefusedWarning,
} from './submission-cut-in'
import { ABORT_GRACE_MS, KEY_SETTLE_MS, NOT_INTERRUPTED } from './turn-interrupt'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout } = registeredTimers('core.pty.codex-held-submissions')

export interface HeldSubmission {
  id: string
  text: string
  userText: string
  /** Builds what the model gets, with the history the chat still owes it. */
  prepare?: PrepareSubmission
  accepted?: () => void
  released?: () => void
  createdAt: number
  /** Delivered into the running turn. */
  cutIn?: boolean
  /** codex turned its steer away: it goes as the next turn. */
  steerRefused?: string
  /** "Interrupt and send" asked codex to end the running turn. */
  interrupting?: boolean
  /** The latest press: an earlier one's outcome says nothing about it. */
  interruptAttempt?: number
}

/** The text as it goes now. Not built while the message waits: another one may
 *  be cancelled or go first, and the history belongs to the one that goes. */
export function prepareHeld(item: HeldSubmission): string {
  const prepared = item.prepare?.()
  item.accepted = prepared?.accepted
  item.released = prepared?.released
  return prepared?.text ?? item.text
}

/** What the text carried was taken with it, or is free for the next message. */
export function settleHeld(item: HeldSubmission, taken: boolean): void {
  const { accepted, released } = item
  item.accepted = item.released = undefined
  if (taken) accepted?.()
  else released?.()
}

export class CodexHeldSubmissions {
  private readonly held = new Map<string, HeldSubmission>()
  private prioritized?: string
  private readonly offInput: () => void
  readonly steers: CodexSteers

  constructor(
    private readonly session: PtySession,
    /** A turn runs, or a message is on its way to the thread. */
    private readonly busy: () => boolean,
    /** Hands the message to the thread (it starts a turn, or steers one). */
    private readonly deliver: (item: HeldSubmission) => void,
    private readonly canSteer: () => boolean = busy,
    /** Ends the running turn; resolves to a reason when it could not. */
    private readonly abort?: () => Promise<string | undefined> | void,
  ) {
    this.steers = new CodexSteers(session)
    this.offInput = onInputActivity(session, () => this.refresh())
  }

  close(): void {
    this.offInput()
    this.returnAll(SESSION_ENDED)
    this.steers.ended(SESSION_ENDED)
  }

  /** Another engine takes the chat over (see CliSubmissions.retire). */
  retire(): { moved: CarriedSubmission[]; returned: CarriedSubmission[] } {
    const moved = [...this.held.values()].map(({ id, userText, createdAt }) => ({ id, text: userText, createdAt }))
    this.held.clear()
    return { moved, returned: this.steers.retire() }
  }

  refresh(): void {
    for (const item of [...this.held.values()])
      if (!this.cutIn(item)) this.publish(item, 'queued', item.interrupting ? INTERRUPTING : item.steerRefused)
  }

  /** Send now by default: into the running turn as soon as codex can take it there. */
  private cutIn(item: HeldSubmission): boolean {
    if (!cutInByDefault() || !mayCutIn(this.session, item) || !this.actions(item).includes('push')) return false
    this.held.delete(item.id)
    this.steerInto(item)
    return true
  }

  private steerInto(item: HeldSubmission): void {
    item.cutIn = true
    item.steerRefused = undefined
    this.publish(item, 'sending')
    this.deliver(item)
  }

  /** codex did not take the steer: it waits, first, for the next turn. */
  requeue(item: HeldSubmission, reason: string): void {
    item.cutIn = undefined
    item.steerRefused = steerRefusedWarning(reason)
    this.held.set(item.id, item)
    this.prioritized ??= item.id
    this.publish(item, 'queued', item.steerRefused)
    this.next()
  }

  private actions(item: HeldSubmission): SubmissionAction[] {
    const actions: SubmissionAction[] = ['cancel']
    if (this.busy() && !this.session.pendingElicitations?.size) {
      if (this.canSteer() && !waitsForTurn(this.session, item.userText)) actions.push('push')
      if (this.abort) actions.push('interrupt')
    }
    return actions
  }

  /** Keeps the message while a turn runs; false: deliver it now. */
  hold(item: HeldSubmission): boolean {
    if (!this.configurationPending() && !this.busy() && !this.held.size) return false
    this.held.set(item.id, item)
    if (!this.cutIn(item)) this.publish(item, 'queued')
    return true
  }

  /** Steer: the waiting message goes into the running turn now. */
  push(id: string): void {
    const item = this.held.get(id)
    if (!item) return
    if (!this.actions(item).includes('push')) return this.publish(item, 'queued', actionNotTaken('push', this.busy()))
    this.held.delete(id)
    this.steerInto(item)
  }

  /** Legacy wire action delegates to the same delivery path. */
  steer(id: string): void {
    this.push(id)
  }

  /** Runs a client's action; a reason when it cannot (the socket answers it). */
  action(id: string, action: string): string | undefined {
    if (!this.held.has(id)) return action === 'dismiss' ? undefined : notWaiting()
    if (action === 'push' || action === 'steer') this.push(id)
    else if (action === 'cancel') this.cancel(id)
    else if (action === 'interrupt') this.interrupt(id)
    else return actionNotTaken(action, this.busy())
  }

  interrupt(id: string): void {
    const item = this.held.get(id)
    if (!item) return
    if (!this.actions(item).includes('interrupt'))
      return this.publish(item, 'queued', actionNotTaken('interrupt', this.busy()))
    this.prioritized = id
    item.interrupting = true
    this.publish(item, 'queued', INTERRUPTING)
    // Every outcome is answered: the turn's end delivers it, or the row says why it could not end.
    const attempt = (item.interruptAttempt = (item.interruptAttempt ?? 0) + 1)
    const failed = (warning: () => string) => {
      if (this.held.get(id) !== item || item.interruptAttempt !== attempt) return
      item.interrupting = undefined
      this.publish(item, 'queued', warning())
    }
    void Promise.resolve(this.abort?.()).then((why) => {
      if (why) return failed(() => actionNotTaken('interrupt', this.busy(), why))
      // codex took the request; a turn that goes on all the same is said, not waited for.
      setTimeout(() => this.busy() && failed(() => NOT_INTERRUPTED), ABORT_GRACE_MS + KEY_SETTLE_MS).unref?.()
    })
  }

  cancel(id: string): void {
    const item = this.held.get(id)
    if (!item) return
    this.held.delete(id)
    this.publish(item, 'cancelled', RETURNED_BY_CANCEL, 'person')
  }

  /** Escape: every waiting message goes back to its sender, none is sent. */
  returnAll(warning?: string): string[] {
    const returned = [...this.held.values()]
    this.held.clear()
    for (const item of returned)
      this.publish(item, 'cancelled', warning ?? RETURNED_BY_ESCAPE, warning === undefined ? 'person' : 'refused')
    return returned.map((item) => item.id)
  }

  get size(): number {
    return this.held.size
  }

  /** The turn ended: the next waiting message starts the next one. */
  next(): void {
    this.refresh()
    if (this.configurationPending() || this.busy()) return
    const first = (this.prioritized && this.held.get(this.prioritized)) || this.held.values().next().value
    if (!first) return
    this.prioritized = undefined
    this.held.delete(first.id)
    this.deliver(first)
  }

  private configurationPending(): boolean {
    return deferUntilConfigured(this.session, this, () => this.next())
  }

  private publish(
    item: HeldSubmission,
    state: 'queued' | 'sending' | 'cancelled',
    warning?: string,
    returned?: 'refused' | 'person',
  ): void {
    publishSubmission(this.session, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: item.id,
      text: item.userText,
      state,
      cancelable: state === 'queued',
      actions: state === 'queued' ? this.actions(item) : [],
      ...(warning ? { warning } : {}),
      ...(returned ? { rejected: true } : {}),
      ...(returned === 'person' ? { takenBack: true } : {}),
      ...(item.cutIn ? { cutIn: true } : {}),
      createdAt: item.createdAt,
    })
  }
}
