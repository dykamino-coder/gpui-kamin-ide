// The conversation side of a BridgeSession: the conversation it is bound to,
// under the same identity rules as a KaminIDE tab (the SessionCore's
// ConversationIdentity), and the shell's way out when resuming it fails.
import { isAgentEngine } from './engine-description.js'
import type { ConversationIdentity } from './identity.js'
import type { BridgeSessionOptions } from './session-types.js'
import { sessionStartFrame, type SessionStartFrame } from './start.js'
import { Channel } from './util.js'
import { wait, type Lifetime, type WaitOptions } from './wait.js'

export const STILL_RESUMING = 'Still trying to resume this conversation; conversation.startNew() leaves it'
export const RESUME_KEEPS_FAILING = 'Resuming this conversation keeps failing; conversation.retry() or conversation.startNew()'

/** What a program sees of a session's conversation (BridgeSession.conversation). */
export interface ConversationView {
  /** The conversation the session is bound to (null until the server names a new one). */
  readonly id: string | null
  /** Leave the stored conversation for a new one (after a refusal to resume or a park). */
  startNew(): void
  /** Resume the stored conversation again (after the session parked). */
  retry(): void
  /** The id of the conversation the session is bound to, once the server has
   *  named it (at once when it has; a new conversation still pending is not
   *  named by the old id). Rejects with a SessionError: `timeout` (30 s by
   *  default), `aborted` or `closed`. */
  identified(options?: WaitOptions): Promise<string>
}

export const IDENTIFIED_WAIT_MS = 30_000

export class SessionConversation implements ConversationView {
  private readonly named = new Channel<void>()
  private engine: string | undefined
  private model: string | null | undefined

  // Only a server confirmation supersedes the shell's initial selection.
  selected(engine: unknown, model: unknown): void {
    if (isAgentEngine(engine)) {
      this.engine = engine
      this.model = null
    }
    if (typeof model === 'string' || model === null) this.model = model
  }

  constructor(
    /** The identity state machine of the session's core. */
    readonly identity: ConversationIdentity,
    private readonly choose: { startNew(): void; retry(): void },
    private readonly life: Lifetime,
  ) {}

  identified(options: WaitOptions = {}): Promise<string> {
    return wait('conversation id', this.life, options, IDENTIFIED_WAIT_MS, (resolve) => {
      const check = () => {
        const id = this.identity.conversationId
        if (id && !this.identity.pendingNewConversation) resolve(id)
      }
      const off = this.named.on(check)
      check()
      return off
    })
  }

  /** The session adopted a conversation id the server announced. */
  adopted(): void {
    this.named.emit()
  }

  /** The conversation the session is bound to (null until the server names a new one). */
  get id(): string | null {
    return this.identity.conversationId
  }
  /** Leave the stored conversation for a new one (after a refusal to resume or a park). */
  startNew(): void {
    this.engine = undefined
    this.model = undefined
    this.choose.startNew()
  }
  /** Resume the stored conversation again (after the session parked). */
  retry(): void {
    this.choose.retry()
  }

  /** The first frame of a session socket: resume the bound conversation, or
   *  create one (then with the shell's model). A create names `previousSessionId`,
   *  the session this client had, so the server keeps one session per client. */
  startFrame(options: BridgeSessionOptions, previousSessionId?: string): SessionStartFrame {
    const conversationId = this.identity.resumeTarget()
    const fields = {
      ...(options.engine ? { engine: options.engine } : {}),
      ...(options.model && !conversationId ? { model: options.model } : {}),
      ...options.start?.(),
    }
    if (this.engine) fields.engine = this.engine
    if (this.model !== undefined) {
      if (this.model && !conversationId) fields.model = this.model
      else delete fields.model
    }
    this.identity.starting()
    return sessionStartFrame({ token: options.token, cwd: options.cwd, conversationId, previousSessionId, fields })
  }
}
