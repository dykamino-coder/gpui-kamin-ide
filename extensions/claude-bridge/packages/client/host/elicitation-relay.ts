// The client end of the MCP question relay (packages/elicitation-contract):
// each tab's session socket is watched for the server's `session:created`,
// which says whether that server runs the relay, and for its answers. A
// question goes to the server only over an open socket whose server advertised
// the version; otherwise the caller asks in the client's own dialog. Every
// question settles once: by the server's answer, or as `cancel` when the
// caller stops waiting, the socket is replaced or closes, or the chat's
// session changes.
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
import { newId } from '../session/util.js'

export interface RelayAnswer {
  action: ElicitationAction
  content?: Record<string, unknown>
}

export type RelayQuestion = Omit<ClientElicitationRequest, 'type' | 'v' | 'id'>

/** The tab's session socket as the relay needs it. */
export interface RelaySocket {
  open(): boolean
  closed(): boolean
  send(text: string): void
}

/** An abort signal (the runtime's AbortSignal fits). */
export interface RelaySignal {
  readonly aborted: boolean
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

interface Link {
  socket: RelaySocket
  supported: boolean
  sessionId?: string | undefined
  pending: Map<string, (answer: RelayAnswer) => void>
}

const CANCEL: RelayAnswer = { action: 'cancel' }
/** Only frames starting with one of these are parsed; the rest of the stream is not read twice. */
export const RELAY_WATCHED = ['"type":"session:created"', '"type":"session:started"', '"type":"client-elicitation:answer"']

function settleAll(link: Link): void {
  for (const finish of [...link.pending.values()]) finish(CANCEL)
}

export class ElicitationRelays {
  private readonly links = new Map<string, Link>()

  /** Watches a tab's new session socket. A tab's earlier socket stops carrying
   *  questions, and sockets already closed are forgotten. Returns the socket's
   *  frame reader (`head` is the frame's start, `text` reads all of it) and its close. */
  attach(socket: RelaySocket, tabId: string): { frame(head: string, text: () => string): void; closed(): void } {
    for (const [id, link] of this.links) {
      if (id === tabId || link.socket.closed()) {
        settleAll(link)
        this.links.delete(id)
      }
    }
    const link: Link = { socket, supported: false, pending: new Map() }
    this.links.set(tabId, link)
    return {
      frame: (head, text) => {
        if (RELAY_WATCHED.some((marker) => head.includes(marker))) this.receive(link, text)
      },
      closed: () => {
        settleAll(link)
        if (this.links.get(tabId) === link) this.links.delete(tabId)
      },
    }
  }

  /** Sends the question to the tab's server, or returns undefined when that
   *  server cannot take it (no socket, not open, older server, or a question
   *  the contract refuses): the caller then asks in its own dialog. */
  relay(tabId: string, question: RelayQuestion, signal: RelaySignal): Promise<RelayAnswer> | undefined {
    const link = this.links.get(tabId)
    if (!link?.supported || !link.socket.open() || signal.aborted) return undefined
    const request = parseClientElicitationRequest({ ...question, type: CLIENT_ELICITATION_REQUEST, v: CLIENT_ELICITATION_VERSION, id: newId() })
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
        if (link.socket.open()) {
          try {
            link.socket.send(JSON.stringify({ type: CLIENT_ELICITATION_CANCEL, v: CLIENT_ELICITATION_VERSION, id: request.id }))
          } catch {
            /* the socket is closing: the server cancels it itself */
          }
        }
        finish(CANCEL)
      }
      link.pending.set(request.id, finish)
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  private receive(link: Link, text: () => string): void {
    let frame: Record<string, unknown>
    try {
      frame = JSON.parse(text())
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
}
