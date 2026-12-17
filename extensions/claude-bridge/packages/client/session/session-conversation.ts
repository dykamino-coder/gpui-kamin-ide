// The conversation side of a BridgeSession: the conversation it is bound to,
// under the same identity rules as a KaminIDE tab (the SessionCore's
// ConversationIdentity), and the shell's way out when resuming it fails.
import type { ConversationIdentity } from './identity.js'
import type { BridgeSessionOptions } from './session-types.js'
import { sessionStartFrame, type SessionStartFrame } from './start.js'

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
}

export class SessionConversation implements ConversationView {
  constructor(
    /** The identity state machine of the session's core. */
    readonly identity: ConversationIdentity,
    private readonly choose: { startNew(): void; retry(): void },
  ) {}

  /** The conversation the session is bound to (null until the server names a new one). */
  get id(): string | null {
    return this.identity.conversationId
  }
  /** Leave the stored conversation for a new one (after a refusal to resume or a park). */
  startNew(): void {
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
    this.identity.starting()
    return sessionStartFrame({ token: options.token, cwd: options.cwd, conversationId, previousSessionId, fields })
  }
}
