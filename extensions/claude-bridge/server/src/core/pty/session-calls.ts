// Calls that name a session by its id, passed to the part that serves them.
import { eventBus } from '../events/bus'
import { debugLog, warnLog } from '../logging'
import { resizeSessionTerminal, submitTextToSession, writeInputToSession } from './session-io'
import { sendMcpCall as sendMcpCallToSession } from './session-mcp-call'
import { sessions } from './session-registry'

/**
 * Write PTY stdin data.
 */
export function writeInput(sessionId: string, data: string): boolean {
  const session = sessions.get(sessionId)
  if (!session) return false
  return writeInputToSession(session, data)
}

/**
 * Submit a full user message (bracketed paste + quiet-window gated CR).
 */
export function submitText(sessionId: string, text: string, submissionId?: string, context?: unknown): void {
  const session = sessions.get(sessionId)
  if (!session) return
  submitTextToSession(session, text, submissionId, context)
}

/**
 * Resize PTY terminal.
 */
export function resizeTerminal(sessionId: string, cols: number, rows: number): void {
  const session = sessions.get(sessionId)
  if (!session) return
  resizeSessionTerminal(session, cols, rows)
}

/**
 * Route a tool call and its optional progress channel to the owning session.
 */
export function sendMcpCall(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  requestId?: string,
  onProgress?: (step: number) => void,
): Promise<unknown> {
  const session = sessions.get(sessionId)
  if (!session) return Promise.reject(new Error(`Session ${sessionId} not found`))
  return sendMcpCallToSession(session, toolName, input, signal, requestId, onProgress)
}

/**
 * Resolve a pending elicitation for a session.
 * Called when the client sends elicitation:response.
 */
export function handleElicitationResponse(
  sessionId: string,
  requestId: string,
  action: 'accept' | 'deny' | 'dismiss',
  content?: Record<string, unknown>,
): void {
  const session = sessions.get(sessionId)
  if (!session) return

  // The answer belongs to the request waiting for it. A late or repeated one
  // finds none and is dropped: it never becomes a user message of its own.
  const pending = session.pendingElicitations.get(requestId)
  if (!pending) {
    warnLog('Elicitation response for unknown requestId', { sessionId, requestId })
    return
  }

  session.pendingElicitations.delete(requestId)
  pending.resolve({ action, content })
  eventBus.emit('elicitation:resolved', { sessionId, requestId, action })
  debugLog('Elicitation resolved', { sessionId, requestId, action })
}
