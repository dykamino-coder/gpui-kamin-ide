import type { WebSocket as WS } from 'ws'
import { debugLog } from '../logging'
import { periodic } from '../utils/periodic-timers'

/** Detects half-open sockets that the OS hasn't reported as closed. Common when
 *  the client suspends (laptop lid close), drops a VPN, or roams between WiFi
 *  networks — TCP RST never arrives, so the server would keep the WS and its
 *  session for good. A ping goes every 15 s; without a pong by the next tick
 *  the connection is terminated, so 'close' fires and cleanup runs. */
export function socketHeartbeat(ws: WS, sessionId: () => string | null): { clear(): void } {
  let isAlive = true
  ws.on('pong', () => {
    isAlive = true
  })
  return periodic('session-ws.heartbeat', 15_000, () => {
    if (!isAlive) {
      debugLog('Session WS heartbeat timeout — terminating', { sessionId: sessionId() })
      ws.terminate()
      return
    }
    isAlive = false
    try {
      ws.ping()
    } catch {
      /* socket already closing */
    }
  })
}
