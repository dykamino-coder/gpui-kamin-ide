// A ChatGPT message sent while a turn runs waits for the turn's end, as a
// Claude or Antigravity message does (cli-submissions.ts): each then runs as
// its own turn, in order. The chat's immediate clarification (the steer
// action, EngineChatTraits.immediateClarification) hands one into the running
// turn at once instead: codex's turn/steer, which CodexAgentSession.send uses
// for a message that arrives during a turn. Escape returns what still waits.
import { publishSubmission } from './submission-receipts'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import { RETURNED_BY_ESCAPE } from './cli-submissions'
import type { PtySession } from '../types/pty'
import { deferUntilConfigured } from './session-configuration-gate'

export interface HeldSubmission {
  id: string
  text: string
  userText: string
  accepted?: () => void
  createdAt: number
}

const NO_STEER = 'Immediate clarification is unavailable for this message; it remains queued for the next turn.'

export class CodexHeldSubmissions {
  private readonly held = new Map<string, HeldSubmission>()

  constructor(
    private readonly session: PtySession,
    /** A turn runs, or a message is on its way to the thread. */
    private readonly busy: () => boolean,
    /** Hands the message to the thread (it starts a turn, or steers one). */
    private readonly deliver: (item: HeldSubmission) => void,
  ) {}

  /** Keeps the message while a turn runs; false: deliver it now. */
  hold(item: HeldSubmission): boolean {
    if (!this.configurationPending() && !this.busy() && !this.held.size) return false
    this.held.set(item.id, item)
    this.publish(item, 'queued')
    return true
  }

  /** Steer: the waiting message goes into the running turn now. */
  steer(id: string): void {
    const item = this.held.get(id)
    if (!item) return
    if (!this.busy() && this.configurationPending()) return
    if (TERMINAL_COMMAND.test(item.userText)) return this.publish(item, 'queued', NO_STEER)
    this.held.delete(id)
    this.deliver(item)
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
    if (this.configurationPending() || this.busy()) return
    const first = this.held.values().next().value
    if (!first) return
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
      ...(warning ? { warning } : {}),
      ...(rejected ? { rejected: true } : {}),
      createdAt: item.createdAt,
    })
  }
}
