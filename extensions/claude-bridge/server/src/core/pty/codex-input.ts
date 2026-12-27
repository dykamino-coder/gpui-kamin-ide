// The input side of a ChatGPT chat: a message or command waits for its turn,
// goes to the thread, and its receipt says what became of it.
import { promptRefusal } from '@kamin/bridge-submissions'
import { CodexUploads } from '../codex/prompt-input'
import { classifyCodexError, describeCodexError, loginRequired } from '../codex/codex-errors'
import { SteerRefused } from '../codex/steer-refusal'
import { promptHookContext, withContextBlock, withLeadingContextBlock } from '../engine/context-block'
import { runPromptSubmit } from '../hooks/bridge-lifecycle'
import { codexChatCommand } from './codex-chat-commands'
import { CodexHeldSubmissions, prepareHeld, settleHeld, type HeldSubmission } from './codex-held-submissions'
import { showCodexStatus } from './codex-local-status'
import type { CodexSessionBinding } from './codex-session-binding'
import { workspaceAttachments } from './conversation-media'
import { tellModel } from './model-notes'
import { sendToClient } from './session-io'
import { publishSubmission, submissionOriginal } from './submission-receipts'

export class CodexInput {
  readonly uploads = new CodexUploads()
  /** Messages sent during a turn wait for its end (codex-held-submissions.ts). */
  readonly held: CodexHeldSubmissions
  /** Messages handed to the thread whose delivery has not settled yet. */
  private delivering = 0

  constructor(private readonly chat: CodexSessionBinding) {
    this.held = new CodexHeldSubmissions(
      chat.session,
      () => this.busy,
      (item) => this.send(item),
      () => chat.agent.running && !this.delivering && !chat.thread.moving && !chat.navigation.blocked,
      // A reason when the turn could not be asked to end: codex's refusal, or none to end yet.
      () => chat.agent.interrupt().catch((refused: Error) => refused.message || 'ChatGPT refused to end the turn'),
    )
  }

  /** A turn runs, a message is on its way to the thread, or the thread moves. */
  get busy(): boolean {
    return this.chat.turnRuns || this.delivering > 0 || !!this.chat.thread.moving
  }

  submit(text: string, submissionId?: string, userText = text, prepare?: HeldSubmission['prepare']): void {
    const item = { id: submissionId ?? '', text, userText, prepare, createdAt: Date.now() }
    if (submissionId && this.held.hold(item)) return
    this.send(item)
  }

  showStatus(text: string, submissionId?: string): void {
    showCodexStatus(this.chat.runtime.account.known(), this.chat.agent, (status) => {
      this.receipt(text, submissionId, 'read', undefined, status)
      this.chat.appendSystem(status, 'info')
    })
  }

  /** A /rewind panel still open, for a client that attaches now. */
  showNavigation(): void {
    const { session, navigation } = this.chat
    const offer = navigation.current()
    if (!offer) return
    sendToClient(session.ws, {
      type: 'session:submission',
      sessionId: session.id,
      id: `navigation:${offer.id}`,
      text: '/rewind',
      state: 'read',
      committed: true,
      cancelable: false,
      snapshot: true,
      createdAt: Date.now(),
      localResponse: offer.detail,
      navigation: offer,
    })
  }

  liveWork(): 'turn' | 'submission' | null {
    if (this.chat.turnRuns) return 'turn'
    return this.busy || this.chat.navigation.blocked ? 'submission' : null
  }

  private send(item: HeldSubmission): void {
    this.delivering++
    void this.deliver(item)
      .catch((refused: SteerRefused) => this.held.requeue(item, refused.message))
      .finally(() => {
        this.delivering--
        this.held.next()
      })
  }

  /** Receipts carry `userText`: the client's identity of this submission. */
  private async deliver(item: HeldSubmission): Promise<void> {
    const { userText } = item
    const submissionId = item.id || undefined
    let command: ReturnType<typeof codexChatCommand> = null
    try {
      if (this.chat.navigation.blocked)
        throw new Error('History navigation is unconfirmed. Open /rewind before sending.')
      const original = submissionId ? submissionOriginal(this.chat.session, submissionId) : undefined
      if (submissionId)
        this.chat.navigation.store.remember(submissionId, original ?? { text: userText, attachments: [] })
      // Queued behind an app-server restart, then sent to the resumed thread.
      if (this.chat.thread.moving) await this.chat.thread.moving
      // The server's sign-in changed: the next turn runs on the current one.
      await this.chat.thread.leaveReplacedHost()
      const account = await this.chat.runtime.account.status()
      if (!account.loggedIn) {
        // A failed account read (proxy 407, untrusted CA, no route) is shown as
        // such — never as "not signed in".
        const message =
          account.checkFailed && account.error
            ? describeCodexError(account.error)
            : (account.error && account.error.kind !== 'other' ? account.error : loginRequired()).message
        this.receipt(userText, submissionId, 'uncertain', message)
        sendToClient(this.chat.session.ws, { type: 'codex:auth', sessionId: this.chat.session.id, ...account })
        this.chat.appendSystem(message, 'error')
        return
      }
      const text = prepareHeld(item)
      // Chat commands bypass paid model turns and image reads.
      command = codexChatCommand(text)
      const hooks = command ? null : await runPromptSubmit(this.chat.session, userText)
      if (hooks?.blocked) {
        settleHeld(item, false)
        const why = promptRefusal({ kind: 'blocked_by_hook', reason: hooks.blocked })
        // A message of a hook or a monitor has no sender to go back to: the chat says what became of it.
        if (submissionId) this.receipt(userText, submissionId, 'cancelled', why)
        else this.chat.appendSystem(why, 'warning')
        return
      }
      // Keep all hidden blocks on one side so display stripping preserves the user's prompt.
      const wrap =
        original?.attachments.length && !text.startsWith('<!-- bridge-context ')
          ? withContextBlock
          : withLeadingContextBlock
      const prompt = hooks?.context.length ? wrap(text, promptHookContext(hooks.context)) : text
      const input = original?.attachments.length
        ? this.uploads.prompt(prompt, original, workspaceAttachments(this.chat.session, submissionId), submissionId)
        : prompt
      const answer = command
        ? await command.run(this.chat, command.args, submissionId)
        : await this.chat.agent.send(input, submissionId, () => this.chat.turnContext())
      // The RPC can confirm an in-progress turn before turn/started.
      // Publish that state before the read receipt clears the pending send.
      // A turn completed before the RPC returned is already idle.
      if (!this.chat.disposed && !this.chat.turns.open && this.chat.agent.running) this.chat.activity(true)
      if (this.held.steers.waits(item)) return
      settleHeld(item, true)
      this.receipt(userText, submissionId, 'read', undefined, typeof answer === 'string' ? answer : undefined)
    } catch (error) {
      settleHeld(item, false)
      // Sent by a hook or a monitor: no client holds the text, so it goes with the next message.
      if (!submissionId) tellModel(this.chat.session.id, userText)
      // codex said no to the steer: not delivered, it waits for the next turn (send).
      if (error instanceof SteerRefused && submissionId) throw error
      const info = classifyCodexError((error as Error).message)
      // A failed chat command started no turn: its failure is the answer. A message's fate stays unconfirmed.
      if (command) this.receipt(userText, submissionId, 'read', undefined, describeCodexError(info))
      else this.receipt(userText, submissionId, 'uncertain', describeCodexError(info))
    }
  }

  private receipt(
    text: string,
    id: string | undefined,
    state: 'read' | 'uncertain' | 'cancelled',
    warning?: string,
    localResponse?: string,
  ): void {
    if (!id) return
    publishSubmission(this.chat.session, {
      type: 'session:submission',
      sessionId: this.chat.session.id,
      id,
      text,
      state,
      cancelable: false,
      ...(warning ? { warning } : {}),
      ...(state === 'cancelled' ? { rejected: true } : {}),
      ...(localResponse ? { committed: true, localResponse } : {}),
      createdAt: Date.now(),
    })
  }
}
