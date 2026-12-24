import { WebSocketServer, WebSocket as WS } from 'ws'
import type { Server as HttpServer } from 'http'
import type { IncomingMessage } from 'http'
import type { Duplex } from 'stream'
import { isDashboardAuthEnabled, validateDashboardSession } from '../auth/dashboard-auth'
import { commandSnapshot, commandOutput, stopCommand } from '../pty/commands'
import { eventBus } from '../events/bus'
import { dashboardClosed, dashboardOpened } from '../dashboard/background-jobs'
import { getTerminalSessionCount } from './terminal'
import { getAllSessions } from '../pty/session-manager'
import { warnLog } from '../logging'
import { encodeDashboardFrame, readDashboardClientFrame } from '@kamin/bridge-contracts/dashboard-wire'
import { WIRE } from '@kamin/bridge-contracts/wire-versions'
import { feedWireRefused } from './feed-wire'
import { sendFeed } from './feed-writes'
import { SERVER_CLOSING, SERVICE_RESTART_CLOSE_CODE, serverClosing, setServerClosing } from './closing'
import {
  CommandFeed,
  DashboardFanout,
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
    if (serverClosing()) return void socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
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

/** The shutdown begins: no new client, and none that holds no running session (a
 *  sleeping chat, one still starting). The others hear how their session ends. */
export function stopAcceptingClients(): void {
  setServerClosing()
  const kept = new Set<unknown>(getAllSessions().map((session) => session.ws))
  for (const { path, wss } of wsRoutes)
    if (path === '/ws/session')
      for (const ws of wss.clients) if (!kept.has(ws)) ws.close(SERVICE_RESTART_CLOSE_CODE, SERVER_CLOSING)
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

  // A tab whose send buffer is this far behind stops receiving events (a
  // stalled socket would otherwise grow without bound) and gets a new snapshot
  // once it caught up, instead of silently staying stale.
  const MAX_DASH_BUFFERED = 16 * 1024 * 1024
  const resyncs = new WeakMap<object, () => Promise<void>>()
  const fanout = new DashboardFanout({
    maxBuffered: MAX_DASH_BUFFERED,
    resync: (client) => void resyncs.get(client)?.(),
    lagged: (_client, bufferedAmount) =>
      warnLog('dashboard ws: a tab fell behind; it gets a new snapshot once it caught up', { bufferedAmount }),
  })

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
            terminalSessions: getTerminalSessionCount(),
            ptySessions: data.ptySessions,
          }
          if (ws.readyState === WS.OPEN) {
            sendFeed(
              ws,
              encodeDashboardFrame({ type: 'init', seq, data: initData, timestamp: Date.now(), wire: WIRE.dashboard }),
            )
          }
        })
      } catch (err) {
        // Best effort: the client survives without the init payload.
        warnLog('dashboard ws: init payload failed', { error: String(err) })
      } finally {
        sendingInit = false
      }
    }
    resyncs.set(ws, sendInit)
    void sendInit()

    dashboardOpened()
    ws.once('close', () => {
      dashboardClosed()
      commandFeed.unsubscribe(ws)
    })
    ws.on('message', (raw) => {
      void (async () => {
        if (Buffer.byteLength(raw.toString()) > 8192) return
        const msg = readDashboardClientFrame(raw.toString())
        if (!msg) return
        // The client saw a gap in the event numbers: it gets a new snapshot.
        if (msg.type === 'dashboard:resync') return sendInit()
        if (msg.type === 'commands:subscribe') {
          if (feedWireRefused(ws, msg.wire)) return
          if (!(await allowedCommands(msg.token ?? undefined))) return
          commandFeed.subscribe(ws, msg.token ?? undefined)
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
      })().catch((error: unknown) => warnLog('dashboard ws: message failed', { error: String(error) }))
    })

    // No per-client wildcard listener needed — broadcast handles all forwarding
    ws.on('error', () => {})
  })

  // Set broadcast function on eventBus
  eventBus.setBroadcast((event) => {
    // Numbered even with no dashboard connected: the REST session list names
    // the same revision.
    const stamped = stampDashboardEvent(event)
    // No dashboard connected (the common case) → skip the JSON.stringify
    // entirely; otherwise every session/turn event serializes for nobody.
    if (wss.clients.size === 0) return
    fanout.send(wss.clients, encodeDashboardFrame(stamped))
  })
}
