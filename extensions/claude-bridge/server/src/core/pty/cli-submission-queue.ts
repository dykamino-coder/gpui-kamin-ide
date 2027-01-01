// The messages one CLI session holds, which of them is on its way, and what
// the clients are told of each. The other cli-submission files act on it.
import type { PromptEnding } from '@kamin/bridge-submissions'
import type { PtySession } from '../types/pty'
import { final, type Awaiting, type Submission } from './cli-submission-state'
import { submissionActions } from './submission-actions'
import { publishQueueSubmission } from './submission-publication'
import { retainQueueReceipts } from './submission-receipts'
import type { SubmissionTransport } from './submission-transport'
import { untrackTerminalCommand } from './terminal-command-receipts'

/** So many a CLI holds for its turn; the rest wait here, where they can be cancelled. */
const MAX_JOINED = 16

export class SubmissionQueue {
  capable = true
  /** The chat moved to another engine, or the CLI is gone: nothing is reported any more. */
  retired = false
  readonly items = new Map<string, Submission>()
  /** Handed to the CLI and not settled yet, in that order. */
  private handed: Submission[] = []
  /** When the last message went to the CLI (a queue that holds while busy). */
  handOffAt = 0
  /** A command reached the terminal but may still start a turn. */
  commandAt?: number
  /** In hand-off order, which is the order the CLI stores them in. */
  awaiting: Awaiting[] = []
  /** Ends of prompts the CLI recorded without quoting them, not yet given to a message. */
  unquoted: Array<{ ended: PromptEnding; at: number }> = []
  /** Rows already matched: a range the watcher re-reads must not match twice. */
  readonly matchedRows = new Set<string>()
  private advertised = new Map<string, string>()

  constructor(
    readonly session: PtySession,
    readonly mod: SubmissionTransport,
    readonly busy: () => boolean,
    /** The dialog that covers the prompt; `told`: none that Bridge closes itself. */
    readonly dialogEpoch: (told?: boolean) => string | undefined,
    /** Something changed that may let the next message go. */
    readonly changed: () => void,
  ) {
    retainQueueReceipts(session, (id) => this.items.has(id))
  }

  /** The messages handed to the CLI and not settled yet; the first one is next to settle. */
  onWay(): readonly Submission[] {
    return this.handed
  }

  handOver(item: Submission): void {
    if (!this.handed.includes(item)) this.handed.push(item)
  }

  /** No longer on its way (without an item: none of them). */
  letGo(item?: Submission): void {
    this.handed = item ? this.handed.filter((other) => other !== item) : []
  }

  /** One more message may go into the running turn, before or behind those on their way. */
  mayJoin(): boolean {
    if (!this.handed.length) return true
    return !!this.mod.steersQueue && this.handed.length < MAX_JOINED && this.handed.every((item) => item.cutIn)
  }

  /** A submission the CLI has not read yet: the session still owes it a turn. */
  pending(): boolean {
    for (const item of this.items.values()) if (!final(item)) return true
    // Unlike a message, a slash command may never have a transcript receipt.
    // Wait for the same fresh prompt that would admit the next line before
    // allowing a restart, including the gap before the CLI reports a turn.
    if (this.commandAt !== undefined) {
      if (this.mod.promptWait?.(this.commandAt)) return true
      this.commandAt = undefined
    }
    return false
  }

  pendingId(id: string): boolean {
    const item = this.items.get(id)
    return !!item && !final(item)
  }

  emit(item: Submission, snapshot = false): void {
    if (this.retired) return
    const actions = submissionActions(this.session, item, this.mod, this.busy(), !this.mayJoin())
    this.advertised.set(item.id, actions.join(','))
    publishQueueSubmission(this.session, item, snapshot, actions)
  }

  replayId(id: string): boolean {
    const item = this.items.get(id)
    if (!item) return false
    this.emit(item, true)
    return true
  }

  waiting(warning?: string): void {
    const epoch = this.dialogEpoch(true)
    for (const item of this.handed) {
      if (final(item) || (item.warning === warning && item.dialogEpoch === epoch)) continue
      item.warning = warning
      item.dialogEpoch = epoch
      this.emit(item)
    }
  }

  refreshDialog(warning?: string): void {
    for (const item of this.items.values()) {
      if (final(item)) continue
      const epoch = this.dialogEpoch(true)
      const previousEpoch = item.dialogEpoch
      item.dialogEpoch = epoch
      const actions = submissionActions(this.session, item, this.mod, this.busy(), !this.mayJoin())
      if (previousEpoch === epoch && !warning && this.advertised.get(item.id) === actions.join(',')) continue
      if (warning) item.warning = warning
      this.emit(item)
    }
  }

  offers(item: Submission, action: 'push'): boolean {
    return submissionActions(this.session, item, this.mod, true, !this.mayJoin()).includes(action)
  }

  /** The one refusal of a message no engine has taken: it goes back to its sender. */
  refuse(item: Submission, warning: string, takenBack = false): void {
    item.state = 'cancelled'
    item.rejected = true
    item.takenBack = takenBack || undefined
    item.warning = warning
    this.emit(item)
  }

  /** The CLI may have it: never sent again by itself; the transcript settles it, or the user retries or dismisses. */
  unconfirm(item: Submission, warning: string): void {
    item.state = 'uncertain'
    item.warning = warning
    this.emit(item)
  }

  stopAwaiting(item: Submission): void {
    this.awaiting = this.awaiting.filter((wait) => wait.item !== item)
  }

  /** The CLI never got it: no command outcome, no prompt row and no hand-off belong to it. */
  takenBack(item: Submission): void {
    untrackTerminalCommand(this.session, item.id)
    this.stopAwaiting(item)
    this.letGo(item)
  }
}
