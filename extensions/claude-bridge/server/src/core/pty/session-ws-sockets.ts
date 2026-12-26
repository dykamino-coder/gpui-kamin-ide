// Which client sockets are open: the one bound to each running session, and
// those of each token, which hear what concerns the whole session tree.
import { WebSocket as WS } from 'ws'
import { eventBus } from '../events/bus'
import { debugLog } from '../logging'
import { runtimeCounter } from '../utils/runtime-counters'
import { broadcastAgentPreferences } from './session-ws-agent'

/** sessionId → the socket its session is bound to. */
export const sessionSockets = new Map<string, WS>()
/** tokenId → sockets receiving session-tree broadcasts. */
export const tokenSockets = new Map<string, Set<WS>>()
runtimeCounter('sessionSockets', () => sessionSockets.size)
runtimeCounter('tokenSocketSets', () => tokenSockets.size)
runtimeCounter('tokenSockets', () => [...tokenSockets.values()].reduce((n, clients) => n + clients.size, 0))

export function getSessionWs(sessionId: string): WS | undefined {
  return sessionSockets.get(sessionId)
}

export function leaveToken(tokenId: string, ws: WS): void {
  const clients = tokenSockets.get(tokenId)
  clients?.delete(ws)
  if (clients?.size === 0) tokenSockets.delete(tokenId)
}

let agentAuthBroadcast: Promise<void> = Promise.resolve()
const pushAgentAuth = (): void => {
  agentAuthBroadcast = agentAuthBroadcast
    .then(() => broadcastAgentPreferences(tokenSockets))
    .catch((error) => debugLog('agent auth broadcast failed', { error: (error as Error).message }))
}
eventBus.on('claude:account-updated', pushAgentAuth)
eventBus.on('codex:account-updated', pushAgentAuth)
eventBus.on('antigravity:account-updated', pushAgentAuth)

eventBus.on('session:destroyed', (event) => {
  const { sessionId, tokenId } = ((event as { data?: unknown } | undefined)?.data ?? event ?? {}) as {
    sessionId?: string
    tokenId?: string
  }
  if (!sessionId) return
  const socket = sessionSockets.get(sessionId)
  sessionSockets.delete(sessionId)
  if (socket && tokenId && ![...sessionSockets.values()].includes(socket)) leaveToken(tokenId, socket)
})
