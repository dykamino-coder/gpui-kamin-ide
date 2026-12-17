// A ChatGPT message sent while a turn runs waits for the turn's end, as a
// Claude or Antigravity message does (cli-submissions.ts): each then runs as
// its own turn, in order. Send now (the push action) hands one into the running
// turn at once instead: codex's turn/steer, which CodexAgentSession.send uses
// for a message that arrives during a turn. Escape returns what still waits.
import { publishSubmission } from './submission-receipts'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import { RETURNED_BY_ESCAPE } from './cli-submissions'
import type { PtySession } from '../types/pty'
import { deferUntilConfigured } from './session-configuration-gate'
import type { SubmissionAction } from '@kamin/bridge-submissions'
import { onInputActivity } from './input-activity'

export interface HeldSubmission {
  id: string
  text: string
  userText: string
  accepted?: () => void
  createdAt: number
}

export class CodexHeldSubmissions {
  private readonly held = new Map<string, HeldSubmission>()
  private prioritized?: string
  private readonly offInput: () => void

  constructor(
    private readonly session: PtySession,
    /** A turn runs, or a message is on its way to the thread. */
    private readonly busy: () => boolean,
    /** Hands the message to the thread (it starts a turn, or steers one). */
    private readonly deliver: (item: HeldSubmission) => void,
    private readonly canSteer: () => boolean = busy,
    private readonly abort?: () => void,
  ) {
    this.offInput = onInputActivity(session, () => this.refresh())
  }

  close(): void {
    this.offInput()
  }

  refresh(): void {
    for (const item of this.held.values()) this.publish(item, 'queued')
  }

  private actions(item: HeldSubmission): SubmissionAction[] {
    const actions: SubmissionAction[] = ['cancel']
    if (this.busy() && !this.session.pendingElicitations?.size) {
      if (this.canSteer() && !TERMINAL_COMMAND.test(item.userText)) actions.push('push')
      if (this.abort) actions.push('interrupt')
    }
    return actions
  }

  /** Keeps the message while a turn runs; false: deliver it now. */
  hold(item: HeldSubmission): boolean {
    if (!this.configurationPending() && !this.busy() && !this.held.size) return false
    this.held.set(item.id, item)
    this.publish(item, 'queued')
    return true
  }

  /** Steer: the waiting message goes into the running turn now. */
  push(id: string): void {
    const item = this.held.get(id)
    if (!item || !this.actions(item).includes('push')) return
    this.held.delete(id)
    this.deliver(item)
  }

  /** Legacy wire action delegates to the same delivery path. */
  steer(id: string): void {
    this.push(id)
  }

  action(id: string, action: string): void {
    if (action === 'push' || action === 'steer') this.push(id)
    else if (action === 'cancel') this.cancel(id)
    else if (action === 'interrupt') this.interrupt(id)
  }

  interrupt(id: string): void {
    const item = this.held.get(id)
    if (!item || !this.actions(item).includes('interrupt')) return
    this.prioritized = id
    this.abort?.()
  }

  cancel(id: string): void {
    const item = this.held.get(id)
    if (!item) return
    this.held.delete(id)
    this.publish(item, 'cancelled')
  }

  /** Escape: every waiting message goes back to its sender, none is sent. */
  returnAll(): string[] {
    const returned = [...this.held.values()]
    this.held.clear()
    for (const item of returned) this.publish(item, 'cancelled', RETURNED_BY_ESCAPE, true)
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

  private publish(item: HeldSubmission, state: 'queued' | 'cancelled', warning?: string, rejected = false): void {
    publishSubmission(this.session, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: item.id,
      text: item.userText,
      state,
      cancelable: state === 'queued',
      actions: state === 'queued' ? this.actions(item) : [],
      ...(warning ? { warning } : {}),
      ...(rejected ? { rejected: true } : {}),
      createdAt: item.createdAt,
    })
  }
}
