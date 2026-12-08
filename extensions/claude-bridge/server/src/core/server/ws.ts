import { WebSocketServer, WebSocket as WS } from 'ws'
import type { Server as HttpServer } from 'http'
import type { IncomingMessage } from 'http'
import type { Duplex } from 'stream'
import { isDashboardAuthEnabled, validateDashboardSession } from '../auth/dashboard-auth'
import { commandSnapshot, commandOutput, stopCommand } from '../pty/commands'
import { eventBus } from '../events/bus'
import { getTerminalSessionCount } from './terminal'
import { getAllSessions } from '../pty/session-manager'
import { warnLog } from '../logging'
import {
  CommandFeed,
  buildDashboardInit,
  handleCommandMessage,
  stampDashboardEvent,
  type CommandMessage,
} from './dashboard-feed'

const allowedCommands = async (token?: string): Promise<boolean> =>
  !isDashboardAuthEnabled() || (!!token && !!(await validateDashboardSession(token)))

// One command-snapshot pass per second for all subscribed dashboard tabs.
const commandFeed = new CommandFeed({
  sessions: getAllSessions,
  snapshot: commandSnapshot,
  allowed: allowedCommands,
})

// Server boot timestamp — populated once on module load. Surfaced to the
// dashboard as `stats.startedAt` so the Server status card can show
// Started + live Uptime.
const SERVER_STARTED_AT = new Date().toISOString()

// Cache latest health check result so new WS connections get it immediately
let lastHealth: unknown = null
let lastHealthAt: number | null = null
let lastAccount: unknown = null
let lastAccountAt: number | null = null
let lastUsage: unknown = null
eventBus.on('health:updated', (event) => {
  lastHealth = event.data
  lastHealthAt = Date.now()
  // Also cache account data from health updates
  const h = event.data as { account?: unknown }
  if (h?.account) {
    lastAccount = h.account
    lastAccountAt = Date.now()
  }
})

eventBus.on('account:updated', (event) => {
  lastAccount = event.data
  lastAccountAt = Date.now()
})

eventBus.on('usage:updated', (event) => {
  lastUsage = event.data
})

// ---------------------------------------------------------------------------
// WebSocket route registry — multiple WSS on a single HTTP server
// ---------------------------------------------------------------------------

interface WsRoute {
  path: string
  wss: WebSocketServer
}

const wsRoutes: WsRoute[] = []

/** Register a noServer WSS for a given path. Called by attachWebSocket / attachTerminalWebSocket. */
export function registerWsRoute(path: string, wss: WebSocketServer): void {
  wsRoutes.push({ path, wss })
}

/**
 * Install the central `upgrade` handler on the HTTP server.
 * Must be called AFTER all WSS routes are registered.
 */
export function installUpgradeHandler(server: HttpServer): void {
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = request.url?.split('?')[0]
    for (const route of wsRoutes) {
      if (pathname === route.path) {
        route.wss.handleUpgrade(request, socket, head, (ws) => {
          route.wss.emit('connection', ws, request)
        })
        return
      }
    }
    // No matching route — reject
    socket.destroy()
  })
}

/**
 * Attach WebSocket server for dashboard real-time updates.
 * Path: /ws/dashboard
 *
 * Events are forwarded via eventBus.setBroadcast (single JSON.stringify per event).
 * `stats:updated` is throttled to max 2 sends/sec to avoid flooding WS with
 * 50-100KB payloads on every recordX call.
 */
export function attachWebSocket(_server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true })

  // Register route
  registerWsRoute('/ws/dashboard', wss)

  wss.on('connection', (ws: WS) => {
    // The snapshot's session list is read at the revision it is sent with
    // (dashboard-feed.ts): events broadcast while it was built are in it, and
    // the client applies only the ones after it.
    let sendingInit = false
    const sendInit = async (): Promise<void> => {
      if (sendingInit) return
      sendingInit = true
      try {
        await buildDashboardInit({ sessions: getAllSessions }, ({ seq, data }) => {
          const initData = {
            stats: {
              startedAt: SERVER_STARTED_AT,
            },
            health: lastHealth,
            healthCheckedAt: lastHealthAt,
            account: lastAccount,
            accountCheckedAt: lastAccountAt,
            usage: lastUsage,
            terminalSessions: getTerminalSessionCount(),
            ptySessions: data.ptySessions,
          }
          if (ws.readyState === WS.OPEN) {
            ws.send(JSON.stringify({ type: 'init', seq, data: initData, timestamp: Date.now() }))
          }
        })
      } catch (err) {
        // Best effort: the client survives without the init payload.
        warnLog('dashboard ws: init payload failed', { error: String(err) })
      } finally {
        sendingInit = false
      }
    }
    void sendInit()

    ws.once('close', () => commandFeed.unsubscribe(ws))
    ws.on('message', (raw) => {
      void (async () => {
        if (Buffer.byteLength(raw.toString()) > 8192) return
        const msg = JSON.parse(raw.toString()) as { type: string; token?: string; sessionId?: string; id?: string }
        // The client saw a gap in the event numbers: it gets a new snapshot.
        if (msg.type === 'dashboard:resync') return sendInit()
        if (msg.type === 'commands:subscribe') {
          if (!(await allowedCommands(msg.token))) return
          commandFeed.subscribe(ws, msg.token)
          await commandFeed.tick()
          return
        }
        if (msg.type === 'commands:stop' || msg.type === 'commands:output')
          await handleCommandMessage(ws, msg as CommandMessage, {
            sessions: getAllSessions,
            allowed: allowedCommands,
            stop: stopCommand,
            output: commandOutput,
          })
      })().catch(() => {})
    })

    // No per-client wildcard listener needed — broadcast handles all forwarding
    ws.on('error', () => {})
  })

  // Drop dashboard broadcasts to a client whose send buffer is already this far
  // behind — a stalled/slow dashboard socket would otherwise let bufferedAmount
  // grow unbounded (event firehose) until the server OOMs. 16 MiB is generous
  // for the small JSON events; a client that far behind gets stale data anyway.
  const MAX_DASH_BUFFERED = 16 * 1024 * 1024
  function broadcastToAll(json: string): void {
    for (const client of wss.clients) {
      if (client.readyState !== WS.OPEN) continue
      if (client.bufferedAmount > MAX_DASH_BUFFERED) continue
      try {
        client.send(json)
      } catch {
        /* client gone mid-iteration */
      }
    }
  }

  // Set broadcast function on eventBus
  eventBus.setBroadcast((event) => {
    // Numbered even with no dashboard connected: the REST session list names
    // the same revision.
    const stamped = stampDashboardEvent(event)
    // No dashboard connected (the common case) → skip the JSON.stringify
    // entirely; otherwise every session/turn event serializes for nobody.
    if (wss.clients.size === 0) return
    broadcastToAll(JSON.stringify(stamped))
  })
}
