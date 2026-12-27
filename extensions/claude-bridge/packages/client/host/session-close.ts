import { parseFrame, writeFrame } from '../transport/frames.js'
import type { ClientMessage } from '../session/client-frames.js'
import type { FrameOf, ServerFrame } from './server-frame-types.js'
import { SOCKET_CONNECTING, SOCKET_OPEN } from '../transport/socket.js'

const closing = new Set<() => void>()

/** Host shutdown may abandon transport, never retry an unacknowledged command. */
export function closeSessionEndTransports(): void {
  for (const close of [...closing]) close()
}

/** The part of a Node `ws` socket the session end listens on. */
export interface ClosingSocket {
  readonly readyState: number
  send(text: string): void
  close(): void
  on(event: 'error' | 'close', listener: () => void): unknown
  on(event: 'message', listener: (raw: { toString(): string }) => void): unknown
  removeAllListeners(): unknown
}

/** The server's session owns completion. No client grace timer cuts off a hook. */
export function waitForSessionClosed(
  sock: ClosingSocket,
  runHook: (msg: FrameOf<'hook:execute'>, send: (reply: ClientMessage) => void) => Promise<void>,
  onMessage: (msg: ServerFrame) => void = () => {},
  onClosed: () => void = () => {},
  handoffSession?: string,
  recover?: (ids: readonly string[]) => void,
): void {
  let closed = false
  let transferred: readonly string[] = []
  let afterClosed: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    if (closed) return
    closed = true
    clearTimeout(afterClosed)
    closing.delete(finish)
    onClosed()
    if (sock.readyState === SOCKET_OPEN || sock.readyState === SOCKET_CONNECTING) sock.close()
    recover?.(transferred)
  }
  const send = (reply: ClientMessage) => {
    if (sock.readyState === SOCKET_OPEN) writeFrame(sock, reply)
  }
  sock.removeAllListeners()
  sock.on('error', finish)
  sock.on('close', finish)
  sock.on('message', (raw) => {
    if (closed) return
    const msg = parseFrame(raw) as ServerFrame | undefined
    if (!msg) return
    if (msg.type === 'hook:execute') void runHook(msg, send).catch(() => {})
    else if (msg.type === 'session:handoff' && handoffSession && msg.sessionId === handoffSession) {
      if (Array.isArray(msg.transferable)) transferred = msg.transferable
      finish()
    } else if (msg.type === 'session:closed') {
      // SessionEnd sends closed synchronously. The handoff follows from the
      // completion promise. Only bound this tail, never an unfinished hook.
      if (!recover || !msg.sessionId) finish()
      else if (msg.sessionId === handoffSession) afterClosed ??= setTimeout(finish, 5000)
    } else onMessage(msg)
  })
  closing.add(finish)
}