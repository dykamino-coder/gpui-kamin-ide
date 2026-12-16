// The client end of the MCP question relay (packages/elicitation-contract):
// each tab's session socket is watched for the server's `session:created`,
// which says whether that server runs the relay, and for its answers. A
// question goes to the server only over an open socket whose server advertised
// the version; otherwise the caller asks in the client's own dialog. Every
// question settles once: by the server's answer, or as `cancel` when the
// caller stops waiting, the socket is replaced or closes, or the chat's
// session changes.
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import {
  CLIENT_ELICITATION_CANCEL,
  CLIENT_ELICITATION_REQUEST,
  CLIENT_ELICITATION_VERSION,
  advertisesClientElicitation,
  parseClientElicitationAnswer,
  parseClientElicitationRequest,
  type ClientElicitationRequest,
  type ElicitationAction,
} from '@kamin/bridge-elicitation'

export interface RelayAnswer {
  action: ElicitationAction
  content?: Record<string, unknown>
}

export type RelayQuestion = Omit<ClientElicitationRequest, 'type' | 'v' | 'id'>

interface Link {
  socket: WebSocket
  supported: boolean
  sessionId?: string
  pending: Map<string, (answer: RelayAnswer) => void>
}

const CANCEL: RelayAnswer = { action: 'cancel' }
const links = new Map<string, Link>()
// Only these frames are parsed here; the rest of the stream is not read twice.
const WATCHED = ['"type":"session:created"', '"type":"session:started"', '"type":"client-elicitation:answer"']

function settleAll(link: Link): void {
  for (const finish of [...link.pending.values()]) finish(CANCEL)
}

function head(raw: WebSocket.RawData): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (!first) return ''
  const bytes = first instanceof ArrayBuffer ? Buffer.from(first) : first
  return bytes.subarray(0, 80).toString('latin1')
}

function receive(link: Link, raw: WebSocket.RawData): void {
  const start = head(raw)
  if (!WATCHED.some((marker) => start.includes(marker))) return
  let frame: Record<string, unknown>
  try {
    frame = JSON.parse(Array.isArray(raw) ? Buffer.concat(raw).toString() : raw.toString())
  } catch {
    return
  }
  if (frame.type === 'session:created' || frame.type === 'session:started') {
    link.supported = advertisesClientElicitation(frame)
    const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : undefined
    // The questions of an earlier session have no card on the new one.
    if (link.sessionId && sessionId !== link.sessionId) settleAll(link)
    link.sessionId = sessionId
    return
  }
  const answer = parseClientElicitationAnswer(frame)
  if ('error' in answer) return
  link.pending.get(answer.id)?.(answer.content ? { action: answer.action, content: answer.content } : { action: answer.action })
}

/** Watches a tab's new session socket. A tab's earlier socket stops carrying
 *  questions, and sockets already closed are forgotten. */
export function attachElicitationRelay(socket: WebSocket, tabId: string): void {
  for (const [id, link] of links) {
    if (id === tabId || link.socket.readyState === WebSocket.CLOSED) {
      settleAll(link)
      links.delete(id)
    }
  }
  const link: Link = { socket, supported: false, pending: new Map() }
  links.set(tabId, link)
  socket.on('message', (raw: WebSocket.RawData) => receive(link, raw))
  socket.once('close', () => {
    settleAll(link)
    if (links.get(tabId) === link) links.delete(tabId)
  })
}

/** Sends the question to the tab's server, or returns undefined when that
 *  server cannot take it (no socket, not open, older server, or a question
 *  the contract refuses): the caller then asks in its own dialog. */
export function relayToTab(tabId: string, question: RelayQuestion, signal: AbortSignal): Promise<RelayAnswer> | undefined {
  const link = links.get(tabId)
  if (!link?.supported || link.socket.readyState !== WebSocket.OPEN || signal.aborted) return undefined
  const request = parseClientElicitationRequest({
    ...question,
    type: CLIENT_ELICITATION_REQUEST,
    v: CLIENT_ELICITATION_VERSION,
    id: randomUUID(),
  })
  if ('error' in request) return undefined
  try {
    link.socket.send(JSON.stringify(request))
  } catch {
    return undefined
  }
  return new Promise((resolve) => {
    const finish = (answer: RelayAnswer) => {
      if (!link.pending.delete(request.id)) return
      signal.removeEventListener('abort', abort)
      resolve(answer)
    }
    const abort = () => {
      if (!link.pending.has(request.id)) return
      if (link.socket.readyState === WebSocket.OPEN) {
        try {
          link.socket.send(JSON.stringify({ type: CLIENT_ELICITATION_CANCEL, v: CLIENT_ELICITATION_VERSION, id: request.id }))
        } catch { /* the socket is closing: the server cancels it itself */ }
      }
      finish(CANCEL)
    }
    link.pending.set(request.id, finish)
    signal.addEventListener('abort', abort, { once: true })
  })
}
