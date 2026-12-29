// ============================================================================
// Session WebSocket — multiplexed PTY stream + MCP on /ws/session
// ============================================================================
import type { Server as HttpServer } from 'http'
import { WebSocketServer, type WebSocket as WS } from 'ws'
import { UPDATE_CLOSE_CODE } from '@kamin/bridge-client/protocol'
import { warnLog } from '../logging'
import { registerWsRoute } from '../server/ws'
import { onCommandsChanged } from './commands-change'
import { UPDATE_MS } from './session-absence'
import { sendToClient } from './session-io'
import { ChatSocket } from './session-ws-chat'
import { socketHeartbeat } from './session-ws-heartbeat'
import { receiveSocketMessage } from './session-ws-messages'
import { wsDeflateOptions } from './ws-compression'

/** Attach the client host at /ws/session. */
export function attachSessionWebSocket(_server: HttpServer): void {
  // perMessageDeflate: bulk frames (history pages, replays, top-ups, large
  // tool results) are repetitive JSON that deflates 5-10×, and the `ws` CLIENT
  // offers the extension by default; the server just has to accept it (ws-server
  // default is OFF). Small frames are sent as they are: deflating every live
  // record (~1-2 KiB) was the largest single cost on the main thread with 200
  // chats streaming, for a few hundred bytes saved each. Uncompressed and
  // compressed messages mix freely on one permessage-deflate connection (RFC
  // 7692 §6: RSV1 is set per message). The cut-off is `wsCompressMinBytes()`.
  // `ws` honours `threshold` only without server context takeover; with it
  // (the old setting) every frame was deflated whatever its size. Each bulk frame
  // is self-similar enough to keep its ratio on its own, and the connection no
  // longer carries a sliding window between messages.
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: wsDeflateOptions() })
  registerWsRoute('/ws/session', wss)
  wss.on('connection', serveClient)
}

function serveClient(ws: WS): void {
  const socket = new ChatSocket(ws)
  const heartbeat = socketHeartbeat(ws, () => socket.authenticatedSessionId)
  // The client reports on attach and shell changes; server-owned calls
  // request reconciliation when their state changes.
  const offCommands = onCommandsChanged((sessionId) => {
    if (sessionId === socket.authenticatedSessionId && socket.bound) sendToClient(ws, { type: 'commands:request' })
  })
  ws.once('close', offCommands)
  const gone = (code?: number) => {
    heartbeat.clear()
    socket.gone(code === UPDATE_CLOSE_CODE ? UPDATE_MS : undefined)
  }
  ws.on('message', (raw: Buffer | string) => receiveSocketMessage(socket, raw))
  ws.on('close', gone)
  ws.on('error', (err) => {
    warnLog('Session WS error', { error: String(err) })
    gone()
  })
}
