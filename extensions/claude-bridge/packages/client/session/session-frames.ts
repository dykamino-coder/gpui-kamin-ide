// What an admitted server frame does to a BridgeSession (session/admission.ts
// decides which frames get here; the core already took its own).
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import type { ServerFrame } from '../transport/frames.js'
import type { SessionSocket } from '../transport/socket.js'
import type { SessionProtocol } from './core.js'
import type { SessionHistory } from './session-history.js'
import { RESUME_KEEPS_FAILING } from './session-conversation.js'
import { failedState, heldState } from './session-gate.js'
import type { SessionReceipts } from './receipts.js'
import type { SessionReplies } from './replies.js'
import type { SessionState } from './session-types.js'
import type { SessionToolCalls } from './tool-calls.js'
import type { SessionConversation } from './session-conversation.js'
import { readWireAnswer, readWireRefusal } from '../transport/wire-versions.js'
import { classifySessionError } from './session-error-frame.js'

/** The parts of a BridgeSession a frame changes. */
export interface FrameTarget {
  core: SessionProtocol<SessionSocket, ServerFrame>
  conversation: SessionConversation
  tools: SessionToolCalls
  history: SessionHistory
  receipts: SessionReceipts
  replies: SessionReplies
  current(): SessionState
  setState(state: SessionState): void
  /** The session is confirmed: a new conversation's start is done. */
  started(): void
  /** The frame, handled, to the session's message listeners. */
  emit(frame: ServerFrame): void
}

/** One server frame: the core's own first, then the admission every client
 *  uses, then what it does; the listeners hear only what the session took. */
export function dispatchFrame(received: ServerFrame, s: FrameTarget): void {
  const core = s.core
  const frame = core.receive(received)
  if (!frame) return
  if (!core.admit(frame)) return
  handleFrame(frame, s)
  s.emit(frame)
  // History that waited for this identity, in order.
  if (frame.type === 'session:conversation-id' || frame.type === 'session:restarted') core.releaseHistory((held) => dispatchFrame(held, s))
}

function handleFrame(frame: ServerFrame, s: FrameTarget): void {
  const core = s.core
  if (frame.type === 'session:error') {
    const refused = classifySessionError(frame)
    if (refused.kind === 'configuration') {
      // The server keeps the socket for a repaired start: nothing retries by
      // itself; conversation.retry() starts again once the configuration is fixed.
      core.link.clearEstablish()
      core.link.cancelReconnect()
      s.setState(failedState(s.current(), refused.error, { refusal: 'configuration' }))
      return
    }
    if (refused.kind === 'terminal') {
      const held = core.refused(refused.error, refused.retry)
      const refusal = readWireRefusal((frame as { wireRefused?: unknown }).wireRefused) ? 'wire' : 'rejected'
      s.setState(failedState(s.current(), refused.error, held ? { refusal } : {}))
      core.link.socket?.close(1011, 'Session error')
      return
    }
    // An action refusal: the session stays; listeners hear it.
  }
  const restart = frame.type === 'session:restarted'
  if (restart || frame.type === 'session:created' || frame.type === 'session:started') {
    // A server that answers with a session wire this client does not speak is
    // refused before anything of the session is taken (WIRE.session).
    const wire = readWireAnswer('session', frame.wire)
    if (!wire.ok) {
      core.heldRefusal = wire.refusal.message
      s.setState(failedState(s.current(), wire.refusal.message, { refusal: 'wire' }))
      core.link.socket?.close(1002, 'Session wire refused')
      return
    }
    const sessionId = frame.sessionId as string // admission checked it
    if (restart) s.conversation.selected(frame.engine, frame.model)
    else s.started()
    s.setState({ status: 'authenticated', sessionId })
    s.tools.confirmed(sessionId, typeof frame.mcpTaskOwner === 'string' ? frame.mcpTaskOwner : undefined)
    core.link.confirmed()
    if (frame.type === 'session:created') {
      core.confirmed()
      core.reattached()
      s.history.started()
    } else if (restart) {
      s.replies.restarted()
      if (frame.historyKept !== true) s.history.reset()
    }
  } else if (frame.type === 'session:model-changed') {
    s.conversation.selected(undefined, frame.model)
  } else if (frame.type === 'session:conversation-id') {
    // Stale and repeated announcements never move the session (ConversationIdentity).
    const { conversationId, revision, sessionId } = frame as unknown as { conversationId: string; revision?: number; sessionId?: string }
    core.adopt(conversationId, revision, sessionId)
  } else if (frame.type === 'session:submission') s.receipts.emit(frame as unknown as SubmissionUpdate)
  else if (frame.type === 'session:exit') {
    const id = s.current().sessionId
    if (!id || (frame.sessionId ?? id) !== id) return
    // Not a session this socket replaced. One fast exit too many parks until the shell chooses.
    core.exited(typeof frame.code === 'number' ? frame.code : undefined)
    if (core.identity.parked) s.setState(heldState(core.heldRefusal ?? RESUME_KEEPS_FAILING, 'parked'))
    else {
      s.setState({ status: 'disconnected' })
      core.link.scheduleReconnect()
    }
  } else if (!s.tools.receive(frame) && !s.history.receive(frame)) s.replies.receive(frame)
}
