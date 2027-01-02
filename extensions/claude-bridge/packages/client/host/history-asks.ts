// What a chat asks the server of its history: older pages and archived segments.
// A server answers them only to a session it has accepted. Asked between the opening of
// the socket and that moment, it refused the chat itself, and the start began again; asked
// on a socket that then went, nobody answered. So a request waits for the session, and goes
// again with the next one, until its answer is here.
import type { olderPageRequest, segmentRequest } from '../session/history.js'
import { SOCKET_OPEN } from '../transport/socket.js'
import type { ChatHistoryStore } from './chat-history-store.js'

type Request = ReturnType<typeof olderPageRequest> | ReturnType<typeof segmentRequest>
interface Ask {
  request: Request
  /** Asks anew, when no session is there to answer. */
  again: () => void
  socket: unknown
}

const key = (range: { fromTs?: unknown; toTs?: unknown; beforePos?: unknown }): string =>
  JSON.stringify([range.beforePos ?? null, range.fromTs, range.toTs])

export class HistoryAsks {
  private readonly open = new Map<string, Ask>()

  constructor(private readonly history: Pick<ChatHistoryStore, 'ws' | 'state' | 'identityHold' | 'disposed' | 'host'>) {}

  /** The server has accepted the session of the open socket. */
  ready(): boolean {
    const { ws, state, identityHold } = this.history
    return ws?.readyState === SOCKET_OPEN && state.status === 'authenticated' && !identityHold
  }

  ask(request: Request, again: () => void): void {
    const ask: Ask = { request, again, socket: null }
    this.open.set(key(request), ask)
    this.send(ask)
  }

  answered(page: { fromTs?: unknown; toTs?: unknown; beforePos?: unknown }): void {
    this.open.delete(key(page))
  }

  /** A session began, on this socket or after a lost one. */
  started(): void {
    for (const ask of this.open.values()) this.send(ask)
  }

  /** The chat was disconnected: no session comes by itself. */
  left(): void {
    const asks = [...this.open.values()]
    this.open.clear()
    if (!this.history.disposed) for (const ask of asks) ask.again()
  }

  /** The chat left its conversation: the positions were those of its file. */
  clear(): void {
    this.open.clear()
  }

  private send(ask: Ask): void {
    const { ws, host } = this.history
    if (!this.ready() || ask.socket === ws) return
    ask.socket = ws
    host.sendRaw(ask.request)
  }
}
