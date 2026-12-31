// An MCP server that the Bridge client runs asked the person something while
// a chat's tool call was in flight; the client relays the question over the
// chat's session socket (packages/elicitation-contract). It goes the path
// every engine's MCP question goes (mcp-elicitation.ts: Elicitation hooks,
// the chat's card, ElicitationResult hooks) with the client as its source,
// and the answer goes back exactly once. As an approval card does, the
// question a client marks `reconnect` survives a reconnect of the same session:
// an answer reached while the client is away is sent again on the reattach. An
// older client's question is cancelled with its socket. The client cancelling or
// the session's end (rejectPendingForSession) answers `cancel` and leaves no card.
import type { WebSocket as WS } from 'ws'
import {
  CLIENT_ELICITATION_CANCEL,
  CLIENT_ELICITATION_FEATURE,
  CLIENT_ELICITATION_RECONNECT,
  CLIENT_ELICITATION_REQUEST,
  CLIENT_ELICITATION_VERSION,
  clientElicitationAnswer,
  parseClientElicitationCancel,
  parseClientElicitationRequest,
  type ClientElicitationRequest,
} from '@kamin/bridge-elicitation'
import { SUBMISSION_WIRE } from '@kamin/bridge-submissions'
import { WIRE } from '@kamin/bridge-contracts/wire-versions'
import type { McpElicitation, McpElicitationAnswer } from '../types/elicitation'
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import { elicitInChat } from './mcp-elicitation'
import { sendToClient } from './session-io'

/** The session protocol fields every `session:created` and `session:started`
 *  carries, the submission format this server reads among them. */
export const SESSION_PROTOCOLS = {
  // The agreed session wire. This server reads only its newest, so a client it
  // admits (session-wire-version.ts) agrees on exactly this number.
  wire: WIRE.session,
  sessionEndProtocol: 1,
  consoleReplay: 1,
  consoleVisibility: 1,
  submissionWire: SUBMISSION_WIRE,
  [CLIENT_ELICITATION_FEATURE]: CLIENT_ELICITATION_VERSION,
  [CLIENT_ELICITATION_RECONNECT]: true,
} as const

const CANCEL: McpElicitationAnswer = { action: 'cancel' }
interface Held {
  controller: AbortController
  releaseClose?: () => void
  /** Reached while no open socket could carry it: sent on the reattach. */
  answer?: McpElicitationAnswer
}
/** The questions each session has open, by the client's id. */
const held = new Map<string, Map<string, Held>>()

function releaseClose(question: Held): void {
  question.releaseClose?.()
  question.releaseClose = undefined
}

function deliver(session: PtySession, id: string, question: Held): void {
  if (!question.answer || session.ws?.readyState !== 1 /* OPEN */) return
  const questions = held.get(session.id)
  questions?.delete(id)
  if (questions?.size === 0) held.delete(session.id)
  answer(session.ws, id, question.answer)
}

/** A reattached client gets the answers reached while it was away. */
export function resendClientElicitationAnswers(session: PtySession): void {
  for (const [id, question] of [...(held.get(session.id) ?? [])]) deliver(session, id, question)
}

/** The session ended or was replaced: no answer can reach its client any more. */
export function dropClientElicitations(sessionId: string): void {
  const questions = held.get(sessionId)
  held.delete(sessionId)
  for (const question of questions?.values() ?? []) {
    releaseClose(question)
    question.controller.abort(new Error('the session ended'))
  }
}

function toMcpElicitation(request: ClientElicitationRequest): McpElicitation {
  const common = { serverName: request.serverName, from: request.serverName, message: request.message }
  const id = request.elicitationId ? { elicitationId: request.elicitationId } : {}
  return request.mode === 'url'
    ? { ...common, mode: 'url', url: request.url, ...id }
    : {
        ...common,
        mode: 'form',
        ...(request.requestedSchema ? { requestedSchema: request.requestedSchema } : {}),
        ...id,
      }
}

function answer(ws: WS, id: string, result: McpElicitationAnswer): void {
  sendToClient(ws, { ...clientElicitationAnswer(id, result.action, result.content) })
}

/** A message the session socket's own switch does not know; anything other
 *  than the relay's messages is reported as unknown, as before. */
export function handleClientWsMessage(
  ws: WS,
  msg: object,
  session: PtySession | undefined,
  ask: typeof elicitInChat = elicitInChat,
): void {
  const type = (msg as { type?: unknown }).type
  if (type === CLIENT_ELICITATION_CANCEL) {
    const cancel = parseClientElicitationCancel(msg)
    if (!('error' in cancel) && session?.ws === ws)
      held.get(session.id)?.get(cancel.id)?.controller.abort(new Error('cancelled by the client'))
    return
  }
  if (type !== CLIENT_ELICITATION_REQUEST) {
    warnLog('Unknown WS message type', { type })
    return
  }
  const request = parseClientElicitationRequest(msg)
  if ('error' in request) {
    warnLog('Refused a relayed elicitation', { error: request.error })
    if (request.id) answer(ws, request.id, CANCEL)
    return
  }
  if (!session || session.ws !== ws) return answer(ws, request.id, CANCEL)
  const questions = held.get(session.id) ?? new Map<string, Held>()
  held.set(session.id, questions)
  // A repeated id is the same question: it is answered once.
  if (questions.has(request.id)) return
  const question: Held = { controller: new AbortController() }
  questions.set(request.id, question)
  if (!request.reconnect) {
    const onClose = () => question.controller.abort(new Error('the client disconnected'))
    ws.once('close', onClose)
    question.releaseClose = () => ws.off('close', onClose)
  }
  void ask(session, toMcpElicitation(request), question.controller.signal, 'client')
    .catch(() => CANCEL)
    .then((result) => {
      releaseClose(question)
      if (held.get(session.id)?.get(request.id) !== question) return
      question.answer = question.controller.signal.aborted ? CANCEL : result
      deliver(session, request.id, question)
    })
}
