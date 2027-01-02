// The connections of the external connectors: starting one, once at a time;
// stopping it; and starting it again after it drops on its own.
import { loadContent } from './catalog-refresh'
import { connectFailure } from './connect-failure'
import { teardownServer } from './connection-lifecycle'
import { isStdio } from './lazy-tools'
import { connectPluginStdio } from './plugin-bootstrap'
import { awaitsConsent } from './project-consent'
import { beginStart, failStart, reachStage } from './start-report'
import type { McpServerState, TransportContext } from './transports/context'
import { connectHttp, retryableHttpHandshake } from './transports/http'
import { connectSseLegacy } from './transports/sse-legacy'
import { stdioWorkingDirectory } from './transports/stdio'
import { connectWs } from './transports/ws'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Auto-reconnect budget for a flapping/failing server. */
export const MAX_RECONNECT_ATTEMPTS = 10
const MAX_RECONNECT_DELAY_MS = 60_000
/** Up this long, a connection has proved itself: the next drop gets a full budget. */
const STABLE_CONNECTION_MS = 60_000

/** What the connections need of the manager. */
export interface ConnectionsHost {
  servers: Map<string, McpServerState>
  /** The context of the transports, built anew for every use. */
  ctx(): TransportContext
  rpcRequest(id: string, method: string, params: Record<string, unknown>): Promise<unknown>
  offerTools(): void
}

export class Connections {
  private disposed = false
  /** Connects under way, by server id. */
  private readonly inFlight = new Map<string, { done: Promise<void>; cancel: AbortController }>()

  constructor(private readonly host: ConnectionsHost) {}

  /** A second caller gets the connect already under way: of two first calls to
   *  a stopped connector, the later one must not find none and lose its call. */
  connect(id: string): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const { servers } = this.host
    const running = this.inFlight.get(id)
    if (running) {
      if (!running.cancel.signal.aborted) return running.done
      // An immediate re-enable must wait for the old transport to release its
      // handles, but must not mistake its cancellation for a successful start.
      const requested = servers.get(id)
      return running.done.then(() => {
        if (requested?.config.enabled && servers.get(id) === requested) return this.connect(id)
      })
    }
    const state = servers.get(id)
    if (!state || state.status === 'connected' || awaitsConsent(state.config)) return Promise.resolve()
    const cancel = new AbortController()
    const done = this.run(id, state, cancel.signal).finally(() => { this.inFlight.delete(id) })
    this.inFlight.set(id, { done, cancel })
    return done
  }

  /** A tool owns its wait. Other chats can still need the same handshake. */
  async connectForCall(id: string, signal?: AbortSignal): Promise<void> {
    if (!signal) return this.connect(id)
    signal.throwIfAborted()
    const connected = this.connect(id)
    let cancel!: () => void
    const stopped = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason)
    })
    signal.addEventListener('abort', cancel, { once: true })
    try {
      if (signal.aborted) cancel()
      await Promise.race([connected, stopped])
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  /** Connects the enabled connectors that `wanted` picks. */
  async connectEnabled(wanted: (state: McpServerState) => boolean): Promise<void> {
    const network: Promise<void>[] = []
    const coldStdio: string[] = []
    for (const [id, state] of this.host.servers) {
      if (state.permanentFailure || !state.config.enabled || !wanted(state)) continue
      if (isStdio(state.config)) coldStdio.push(id)
      else network.push(this.connect(id))
    }
    // Each stdio initialization may launch a package manager. Keep them off
    // the bare host activation path and bound simultaneous cold launches.
    const pending = coldStdio.values()
    const startStdio = async () => {
      for (const id of pending) {
        if (this.disposed) break
        if (this.host.servers.get(id)?.config.enabled) await this.connect(id)
      }
    }
    await Promise.allSettled([...network, startStdio(), startStdio(), startStdio()])
  }

  /** Stops the connector on purpose: its exit starts no reconnect, and the next
   *  start has a full budget. */
  disconnect(id: string): void {
    this.inFlight.get(id)?.cancel.abort()
    const state = this.host.servers.get(id)
    if (!state) return
    state.expectedDisconnect = true
    clearTimeout(state.reconnectTimer)
    state.reconnectTimer = undefined
    state.reconnectAttempts = 0
    teardownServer(state)
  }

  /** In-flight connects must not come back after it. */
  dispose(): void {
    this.disposed = true
    for (const id of this.host.servers.keys()) this.disconnect(id)
  }

  /** Starts a connector again after its connection dropped by itself, later and
   *  later, up to a limit: one that is broken for good must not churn forever. */
  readonly scheduleReconnect = (id: string, reason: string, kind?: 'stderr-flood'): void => {
    const state = this.host.servers.get(id)
    if (this.disposed || !state) return
    if (state.expectedDisconnect) {
      state.expectedDisconnect = false
      return
    }
    if (!state.config.enabled) return
    const { appendLog, notifyChanged } = this.host.ctx()
    // Refilled only here, and only by a connection that lasted. A connect alone
    // proves the transport, not the server: one that connects and dies seconds
    // later would otherwise be started again every 2 s for the app's whole life.
    const uptime = state.connectedAt !== undefined ? Date.now() - state.connectedAt : 0
    if (uptime >= STABLE_CONNECTION_MS) state.reconnectAttempts = 0
    state.connectedAt = undefined
    const attempts = state.reconnectAttempts ?? 0
    if (attempts >= MAX_RECONNECT_ATTEMPTS) {
      appendLog(id, 'error', `[reconnect] giving up after ${MAX_RECONNECT_ATTEMPTS} attempts — toggle the server off/on to retry`)
      state.status = 'error'
      state.error = `Auto-reconnect gave up after ${MAX_RECONNECT_ATTEMPTS} attempts. Last reason: ${reason}`
      notifyChanged()
      return
    }
    // A noisy process already retried internally. Give its dependency time to start.
    const delayMs = kind === 'stderr-flood' ? MAX_RECONNECT_DELAY_MS : Math.min(2000 * 2 ** attempts, MAX_RECONNECT_DELAY_MS)
    const attempt = `attempt ${attempts + 1}/${MAX_RECONNECT_ATTEMPTS}`
    state.reconnectAttempts = attempts + 1
    appendLog(id, 'warn', `[reconnect] scheduled in ${Math.round(delayMs / 1000)}s (${attempt}) — reason: ${reason}`)
    clearTimeout(state.reconnectTimer)
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = undefined
      const now = this.host.servers.get(id)
      if (!now?.config.enabled || now.status === 'connected' || now.status === 'connecting') return
      appendLog(id, 'info', `[reconnect] attempting (${attempt})`)
      void this.connect(id)
    }, delayMs)
  }

  /** One connect from start to end. It never rejects: the outcome is the server's status. */
  private async run(id: string, state: McpServerState, signal: AbortSignal): Promise<void> {
    const ctx = this.host.ctx()
    const over = () => signal.aborted || this.disposed
    state.status = 'connecting'
    beginStart(state)
    state.expectedDisconnect = false
    state.error = undefined
    // An explicit connect may follow a repair of the path or the config: it gets one fair try.
    state.permanentFailure = undefined
    ctx.notifyChanged()
    try {
      logStart(ctx, id, state)
      await openTransport(ctx, id, state, signal)
      if (over()) return teardownServer(state)
      state.status = 'connected'
      reachStage(state, 'ready')
      state.connectedAt = Date.now()
      await announce(state, over)
      await loadContent({ notifyChanged: ctx.notifyChanged, rpcRequest: this.host.rpcRequest }, id, state)
      if (over()) return
      const found = `${state.tools.length} tools, ${state.resources.length} resources, ${state.resourceTemplates.length} resource templates, ${state.prompts.length} prompts`
      ctx.appendLog(id, 'info', `[connect] done — ${found}`)
      console.log(`[MCP] Connected to "${state.config.name}" — ${found}`)
    } catch (error) {
      if (over()) return teardownServer(state)
      if (state.process || state.config.type === 'ws' || state.config.type === 'sse') teardownServer(state)
      state.status = 'error'
      failStart(state, error)
      await announce(state, over, errorText(error))
      if (over()) return
      const { message, text, hint, cause } = connectFailure(state, error)
      state.error = text
      // A failed HTTP handshake has no child exit or socket close callback.
      // Reuse the same capped backoff only for an explicitly transient failure.
      if (state.config.type === 'http' && !state.reconnectTimer && retryableHttpHandshake(error)) this.scheduleReconnect(id, message)
      ctx.appendLog(id, 'error', `[connect] failed — ${text}`)
      if (hint) ctx.appendLog(id, 'warn', `[connect] hint: ${hint}`)
      console.error(`[MCP] Failed to connect to "${state.config.name}":`, text, ...(cause === undefined ? [] : [cause]))
    }
    ctx.notifyChanged()
    this.host.offerTools()
  }
}

function openTransport(ctx: TransportContext, id: string, state: McpServerState, signal: AbortSignal): Promise<void> {
  switch (state.config.type) {
    case 'sse': return connectSseLegacy(ctx, id)
    case 'http': return connectHttp(ctx, id)
    case 'ws': return connectWs(ctx, id)
    default: return connectPluginStdio(ctx, id, signal)
  }
}

function logStart({ appendLog }: TransportContext, id: string, { config }: McpServerState): void {
  appendLog(id, 'info', `[connect] transport=${config.type} name="${config.name}"`)
  if (config.type === 'stdio' || !config.type) {
    appendLog(id, 'info', `[connect] command: ${config.command} ${(config.args ?? []).join(' ')}`)
    const env = Object.keys(config.env ?? {})
    if (env.length) appendLog(id, 'info', `[connect] env keys: ${env.join(', ')}`)
    appendLog(id, 'info', `[connect] cwd: ${stdioWorkingDirectory(config)}`)
  } else if (config.url) appendLog(id, 'info', `[connect] url: ${config.url}`)
}

/** Bridge's own ConnectorStatusChanged hooks. */
async function announce(state: McpServerState, over: () => boolean, error?: string): Promise<void> {
  try {
    // Loaded late: the hooks import the tools, which import the connectors.
    const { emitBridgeHookEvent } = await import('../hooks/emit-bridge-event')
    if (over()) return
    emitBridgeHookEvent('ConnectorStatusChanged', { name: state.config.name, status: error === undefined ? 'connected' : 'error', ...(error === undefined ? {} : { error }) })
  } catch (failure) {
    console.warn(`[MCP] ConnectorStatusChanged hooks of "${state.config.name}" did not run:`, failure)
  }
}
