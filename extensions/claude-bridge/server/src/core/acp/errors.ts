// ============================================================================
// Failures an ACP client reports upward. Each names one decision the caller
// makes differently: retry later, ask the user to sign in, offer a fresh
// session instead of a resume, or give up on the agent binary.
// ============================================================================

import type { AuthMethod } from './protocol'

/** The agent never became usable: spawn failed, it exited, the handshake timed
 *  out or it speaks another protocol version. Its process is already gone. */
export class AcpStartError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'AcpStartError'
  }
}

/** The agent needs credentials before it opens sessions. Signing in is the
 *  caller's flow; `methods` are what the agent offered at initialize. */
export class AcpAuthRequiredError extends Error {
  constructor(
    readonly methods: AuthMethod[],
    message = 'The agent requires authentication',
  ) {
    super(message)
    this.name = 'AcpAuthRequiredError'
  }
}

/** The agent did not declare what the call needs (`session/load`, an image
 *  prompt, an HTTP MCP server). Nothing was sent. */
export class AcpUnsupportedError extends Error {
  constructor(readonly feature: string) {
    super(`The agent does not support ${feature}`)
    this.name = 'AcpUnsupportedError'
  }
}

/** A turn outlived its deadline, or a cancel was not answered in time: the
 *  agent was stopped because it stopped answering. */
export class AcpTurnTimeoutError extends Error {
  constructor(
    readonly sessionId: string,
    readonly timeoutMs: number,
    reason: 'deadline' | 'cancel-unanswered',
  ) {
    super(
      reason === 'deadline'
        ? `ACP turn in ${sessionId} exceeded ${timeoutMs}ms; the agent was stopped`
        : `ACP agent did not end the cancelled turn in ${sessionId} within ${timeoutMs}ms; the agent was stopped`,
    )
    this.name = 'AcpTurnTimeoutError'
  }
}
