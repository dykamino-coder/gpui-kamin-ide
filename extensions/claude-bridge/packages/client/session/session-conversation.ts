// The conversation side of a BridgeSession: the conversation it is bound to,
// under the same identity rules as a KaminIDE tab (ConversationIdentity), and
// the shell's way out when resuming it fails.
import { ConversationIdentity } from './identity.js'
import type { BridgeSessionOptions } from './session-types.js'
import { sessionStartFrame, type SessionStartFrame } from './start.js'

const STILL_RESUMING = 'Still trying to resume this conversation; conversation.startNew() leaves it'
const RESUME_KEEPS_FAILING = 'Resuming this conversation keeps failing; conversation.retry() or conversation.startNew()'

export class SessionConversation {
  /** The identity state machine; the session feeds it server frames. */
  readonly identity: ConversationIdentity

  constructor(
    id: string | null,
    /** Start again: `fresh` for a new conversation, else resume this one. */
    private readonly reopen: (fresh: boolean) => void,
  ) {
    this.identity = new ConversationIdentity(id)
  }

  /** The conversation the session is bound to (null until the server names a new one). */
  get id(): string | null {
    return this.identity.conversationId
  }
  /** Leave the stored conversation for a new one (after a refusal to resume or a park). */
  startNew(): void {
    if (this.identity.startNew()) this.reopen(true)
  }
  /** Resume the stored conversation again (after the session parked). */
  retry(): void {
    this.identity.retry()
    this.reopen(false)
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

  /** The hint after `failures` establish timeouts in a row, once per episode. */
  establishHint(failures: number): string | undefined {
    return this.identity.establishTimedOut(failures) && this.identity.offer('establish') ? STILL_RESUMING : undefined
  }
  /** session:exit; the refusal that holds the session when it just parked. */
  exited(): string | undefined {
    return this.identity.exited() ? RESUME_KEEPS_FAILING : undefined
  }
}
