// An MCP server that the Bridge client runs asked the person something while
// a chat's tool call was in flight; the client relays the question over the
// chat's session socket (packages/elicitation-contract). It goes the path
// every engine's MCP question goes (mcp-elicitation.ts: Elicitation hooks,
// the chat's card, ElicitationResult hooks) with the client as its source,
// and the answer goes back exactly once. The client cancelling, the socket
// closing or the session being gone answers `cancel` and leaves no card.
import type { WebSocket as WS } from 'ws'
import {
  CLIENT_ELICITATION_CANCEL,
  CLIENT_ELICITATION_FEATURE,
  CLIENT_ELICITATION_REQUEST,
  CLIENT_ELICITATION_VERSION,
  clientElicitationAnswer,
  parseClientElicitationCancel,
  parseClientElicitationRequest,
  type ClientElicitationRequest,
} from '@kamin/bridge-elicitation'
import { SUBMISSION_WIRE } from '@kamin/bridge-submissions'
import type { McpElicitation, McpElicitationAnswer } from '../types/elicitation'
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import { elicitInChat } from './mcp-elicitation'
import { sendToClient } from './session-io'

/** The session protocol fields every `session:created` and `session:started`
 *  carries, the submission format this server reads among them. */
export const SESSION_PROTOCOLS = {
  sessionEndProtocol: 1,
  submissionWire: SUBMISSION_WIRE,
  [CLIENT_ELICITATION_FEATURE]: CLIENT_ELICITATION_VERSION,
} as const

const CANCEL: McpElicitationAnswer = { action: 'cancel' }
/** The questions each socket has open, by the client's id. */
const open = new WeakMap<WS, Map<string, AbortController>>()

function requestsOf(ws: WS): Map<string, AbortController> {
  let requests = open.get(ws)
  if (requests) return requests
  const created = new Map<string, AbortController>()
  open.set(ws, created)
  ws.once('close', () => {
    for (const controller of created.values()) controller.abort(new Error('the client disconnected'))
  })
  return created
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
    if (!('error' in cancel)) open.get(ws)?.get(cancel.id)?.abort(new Error('cancelled by the client'))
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
  const requests = requestsOf(ws)
  // A repeated id is the same question: it is answered once.
  if (requests.has(request.id)) return
  if (!session || session.ws !== ws) return answer(ws, request.id, CANCEL)
  const controller = new AbortController()
  requests.set(request.id, controller)
  void ask(session, toMcpElicitation(request), controller.signal, 'client')
    .catch(() => CANCEL)
    .then((result) => {
      if (requests.get(request.id) !== controller) return
      requests.delete(request.id)
      answer(ws, request.id, controller.signal.aborted ? CANCEL : result)
    })
}
