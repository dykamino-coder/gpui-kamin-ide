import WebSocket from 'ws'

const closing = new Set<() => void>()

/** Host shutdown may abandon transport, never retry an unacknowledged command. */
export function closeSessionEndTransports(): void {
  for (const close of [...closing]) close()
}

type Socket = Pick<WebSocket, 'readyState' | 'send' | 'close' | 'on' | 'removeAllListeners'>

/** The server's session owns completion. No client grace timer cuts off a hook. */
export function waitForSessionClosed(
  sock: Socket,
  runHook: (msg: unknown, send: (reply: unknown) => void) => Promise<void>,
  onMessage: (msg: unknown) => void = () => {},
  onClosed: () => void = () => {},
  handoffSession?: string,
): void {
  let closed = false
  const finish = () => {
    if (closed) return
    closed = true
    closing.delete(finish)
    onClosed()
    if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) sock.close()
  }
  const send = (reply: unknown) => {
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(reply))
  }
  sock.removeAllListeners()
  sock.on('error', finish)
  sock.on('close', finish)
  sock.on('message', (raw: WebSocket.RawData) => {
    if (closed) return
    let msg: { type?: string; sessionId?: string }
    try { msg = JSON.parse(raw.toString()) as typeof msg } catch { return }
    if (msg.type === 'hook:execute') void runHook(msg, send).catch(() => {})
    else if (msg.type === 'session:closed' ||
      (msg.type === 'session:handoff' && handoffSession && msg.sessionId === handoffSession)) finish()
    else onMessage(msg)
  })
  closing.add(finish)
}
