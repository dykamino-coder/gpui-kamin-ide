// A message sent into a running ChatGPT turn. codex answers turn/steer at once
// but keeps the text in memory until its next model request; the stored prompt
// row is the receipt. A turn that is interrupted or dies before that drops the
// text, and it goes back to its sender.
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'
import type { CarriedSubmission } from './cli-submission-state'
import { settleHeld, type HeldSubmission } from './codex-held-submissions'
import { CodexSubmissionRows } from './codex-submission-rows'
import { publishSubmission, recordSubmissionRow } from './submission-receipts'

const TURN_ENDED = 'Not sent: the turn ended before ChatGPT took this message.'

export class CodexSteers {
  private readonly rows = new CodexSubmissionRows()
  private readonly sent = new Map<string, HeldSubmission>()

  constructor(private readonly session: PtySession) {}

  /** codex accepted the message; false: its row is stored already (or is not
   *  expected), so it is read. True: the row will say so. */
  waits(item: HeldSubmission): boolean {
    if (!item.cutIn || !item.id || !this.rows.waiting(item.id)) return false
    this.sent.set(item.id, item)
    return true
  }

  observe(event: AgentEvent, written: boolean): void {
    const match = this.rows.observe(event, written)
    if (match) recordSubmissionRow(this.session, match.id, match.uuid)
    // A row that could not be written is still a message codex took.
    for (const item of this.sent.values()) if (!this.rows.waiting(item.id)) this.settle(item, true)
  }

  /** The turn is over: codex holds none of its messages any more. */
  ended(warning = TURN_ENDED): void {
    for (const item of this.sent.values()) this.settle(item, false, warning)
  }

  retire(): CarriedSubmission[] {
    const items = [...this.sent.values()]
    this.sent.clear()
    for (const item of items) settleHeld(item, false)
    return items.map((item) => ({ id: item.id, text: item.userText, createdAt: item.createdAt }))
  }

  private settle(item: HeldSubmission, read: boolean, warning?: string): void {
    this.sent.delete(item.id)
    settleHeld(item, read)
    publishSubmission(this.session, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: item.id,
      text: item.userText,
      cancelable: false,
      createdAt: item.createdAt,
      ...(read ? { state: 'read', cutIn: true } : { state: 'cancelled', rejected: true, warning }),
    })
  }
}
