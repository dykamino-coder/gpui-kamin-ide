// The client end of the MCP question relay (packages/elicitation-contract):
// each tab's session socket is watched for the server's `session:created`,
// which says whether that server runs the relay, and for its answers. A
// question goes to the server only over an open socket whose server advertised
// the version; otherwise the caller asks in the client's own dialog. Every
// question settles once: by the server's answer, or as `cancel` when the
// caller stops waiting or the chat's session changes. As an approval card, it
// survives a reconnect of the same session: the server keeps the question and
// answers on the new socket, and a cancel made while the link was down is sent
// once the session is back.
import {
  CLIENT_ELICITATION_CANCEL,
  CLIENT_ELICITATION_REQUEST,
  CLIENT_ELICITATION_VERSION,
  advertisesClientElicitation,
  keepsClientElicitations,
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

/** A tab's questions, kept across the sockets of one server session. */
interface Questions {
  sessionId?: string | undefined
  pending: Map<string, (answer: RelayAnswer) => void>
  /** Cancelled while no socket was open: sent when the same session is back. */
  cancels: Set<string>
}

interface Link {
  socket: RelaySocket
  supported: boolean
  /** The server keeps questions across a reconnect (an older one cancels them with the socket). */
  keeps: boolean
  questions: Questions
}

const CANCEL: RelayAnswer = { action: 'cancel' }
/** Only frames starting with one of these are parsed; the rest of the stream is not read twice. */
export const RELAY_WATCHED = ['"type":"session:created"', '"type":"session:started"', '"type":"client-elicitation:answer"']

function settleAll(questions: Questions): void {
  questions.cancels.clear()
  for (const finish of [...questions.pending.values()]) finish(CANCEL)
}

export class ElicitationRelays {
  private readonly links = new Map<string, Link>()

  /** Watches a tab's new session socket. The tab's open questions move to it
   *  (they settle if it turns out to carry another session); closed sockets
   *  without questions are forgotten. Returns the socket's frame reader (`head`
   *  is the frame's start, `text` reads all of it) and its close. */
  attach(socket: RelaySocket, tabId: string): { frame(head: string, text: () => string): void; closed(): void } {
    const earlier = this.links.get(tabId)
    for (const [id, link] of this.links) if (link.socket.closed() && !link.questions.pending.size) this.links.delete(id)
    const link: Link = { socket, supported: false, keeps: false, questions: earlier?.questions ?? { pending: new Map(), cancels: new Set() } }
    this.links.set(tabId, link)
    return {
      frame: (head, text) => {
        if (this.links.get(tabId) === link && RELAY_WATCHED.some((marker) => head.includes(marker))) this.receive(link, text)
      },
      // A cut link keeps its questions for the reconnect when the server does;
      // the caller's own end (its tool call, the tab's disposal) still cancels them.
      closed: () => {
        if (this.links.get(tabId) !== link) return
        if (!link.keeps) settleAll(link.questions)
        if (!link.questions.pending.size) this.links.delete(tabId)
      },
    }
  }
  /** Sends the question to the tab's server, or returns undefined when that
   *  server cannot take it (no socket, not open, older server, or a question
   *  the contract refuses): the caller then asks in its own dialog. */
  relay(tabId: string, question: RelayQuestion, signal: RelaySignal): Promise<RelayAnswer> | undefined {
    const link = this.links.get(tabId)
    if (!link?.supported || !link.socket.open() || signal.aborted) return undefined
    const request = parseClientElicitationRequest({ ...question, type: CLIENT_ELICITATION_REQUEST, v: CLIENT_ELICITATION_VERSION, id: newId(), ...(link.keeps ? { reconnect: true } : {}) })
    if ('error' in request) return undefined
    try {
      link.socket.send(JSON.stringify(request))
    } catch {
      return undefined
    }
    const { questions } = link
    return new Promise((resolve) => {
      const finish = (answer: RelayAnswer) => {
        if (!questions.pending.delete(request.id)) return
        signal.removeEventListener('abort', abort)
        resolve(answer)
      }
      const abort = () => {
        if (!questions.pending.has(request.id)) return
        const current = this.links.get(tabId)
        if (current?.questions !== questions || !this.cancel(current, request.id)) questions.cancels.add(request.id)
        finish(CANCEL)
      }
      questions.pending.set(request.id, finish)
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  /** Tells the server the question is withdrawn; false when the socket cannot carry it. */
  private cancel(link: Link, id: string): boolean {
    if (!link.socket.open()) return false
    try {
      link.socket.send(JSON.stringify({ type: CLIENT_ELICITATION_CANCEL, v: CLIENT_ELICITATION_VERSION, id }))
      return true
    } catch {
      return false
    }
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
      link.keeps = keepsClientElicitations(frame)
      const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : undefined
      const { questions } = link
      // The questions of an earlier session have no card on the new one.
      if (questions.sessionId && sessionId !== questions.sessionId) settleAll(questions)
      questions.sessionId = sessionId
      for (const id of [...questions.cancels]) if (this.cancel(link, id)) questions.cancels.delete(id)
      return
    }
    const answer = parseClientElicitationAnswer(frame)
    if ('error' in answer) return
    link.questions.pending.get(answer.id)?.(answer.content ? { action: answer.action, content: answer.content } : { action: answer.action })
  }
}
