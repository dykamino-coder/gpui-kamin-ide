import { webSocketPort, type SessionSocket, type SocketListener } from '@kamin/bridge-client'
import { readFrames, encodeFrame } from './socket-frame.js'
import {
  Liveness,
  ReconnectSchedule,
  SOCKET_OPEN_TIMEOUT_MS,
  readWireAnswer,
  readWireRefusal,
  type WireRefusal,
} from '@kamin/bridge-client/protocol'
import type { HostPort } from './host-port.js'
import { SubmissionOutbox, type ReplayOptions } from './submission-outbox.js'
import { WaitingReceipts } from './waiting-receipts.js'
export type { HostPort } from './host-port.js'

// Cookie-authenticated /bridge WebSocket of a workspace host. Shared by the
// bundled browser UI and @kaminide/bridge-browser-client.
/** `authentication-required` (close 4001) and `closed` (4002/4008) are terminal; the rest retry with
 *  the Bridge client's one reconnect policy (@kamin/bridge-client ReconnectSchedule). */
export type ConnectionState = 'connecting' | 'connected' | 'offline' | 'authentication-required' | 'closed'
/** The subset of the DOM WebSocket the transport uses; tests and other runtimes may supply their own. */
export type BridgeSocketLike = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'close' | 'onopen' | 'onclose' | 'onmessage' | 'onerror'>
export interface BridgeSocketOptions extends ReplayOptions {
  /** Absolute ws:/wss: URL whose path is exactly /bridge. */
  url: string
  createSocket?: (url: string) => BridgeSocketLike
  onState?: (state: ConnectionState) => void
  /** The open connection carries nothing now (true), or does again (false). Any
   *  new state ends the silence too. A host of an older version cannot be asked. */
  onSilent?: (silent: boolean) => void
  /** Keeps the host's logical file view across reloads of this document. */
  fileViewIdentity?: { get(): string | undefined; set(id: string): void }
  /** The host and this page do not speak one workspace wire: the socket is
   *  closed for good (state `closed`) and this says which side to update. */
  onWireRefused?: (refusal: WireRefusal) => void
}
export type BridgeSocket = HostPort & Required<Pick<HostPort, 'onHostMessage' | 'onDisconnect'>> & {
  /** Opens a connection. An open one that is silent is replaced, unless it is
   *  heard again in a moment: the caller knows that the host can be reached. */
  connect(): void
  /** Asks now whether the host still answers. */
  check(): void
  /** The host answers other requests: an attempt that does not open was refused. */
  refuses(now: boolean): void
  dispose(): void
  /** Explicit sign-out discards this account's pending sends. */
  clearSubmissions(): void
  /** The page is hidden but kept (back/forward cache): close the connection and
   *  stop reconnecting, keeping every subscription. */
  suspend(): void
  /** The kept page is shown again: reconnect the same transport; subscribers get
   *  `bridge:reconnected` and reconcile what changed while it was away. */
  resume(): void
}

/** The host answers a new request: the open connection gets this long to be heard. */
const REPLACE_AFTER_MS = 1_000

/** Cookie-authenticated same-origin socket. Only opted-in identified submissions can be replayed. */
export function createBrowserSocket(options: BridgeSocketOptions): BridgeSocket {
  const url = new URL(options.url)
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || !url.pathname.endsWith('/bridge')) throw new Error('Invalid workspace socket URL')
  const messages = new Set<(frame: unknown) => void>()
  const disconnects = new Set<() => void>()

  // The package's socket port: the one WebSocket adapter of every Bridge client.
  const factory = webSocketPort(address => options.createSocket?.(address) ?? new WebSocket(address))
  let socket: SessionSocket | undefined
  const retry = new ReconnectSchedule()
  const liveness = new Liveness()
  let silent = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let suspended = false
  let connectedBefore = false

  // Whether this connection's first frame carried the page's workspace wire.
  let announced = false
  let state: unknown
  const waiting = new WaitingReceipts()
  const outbox = options.submissionStorage && new SubmissionOutbox(options, url.href, {
    submit: args => post({ kind: 'send', channel: 'pty-submit-text', args }),
    action: (tab, id, action) => post({ kind: 'send', channel: 'submission-action', args: [tab, id, action] }),
    buffered: () => socket?.bufferedAmount ?? 0,
    restart() { api.suspend(); api.resume() },
    cancel: (tab, id) => waiting.heard('session:submission', [tab, { id, state: 'cancelled' }]),
  })

  function clearDeadline(): void { clearTimeout(deadline); deadline = undefined }
  function release() {
    outbox?.stop()
    liveness.stop()
    silent = false
    const current = socket
    socket = undefined
    // A closing WebSocket may outlive the page and retain unfinished replies.
    current?.release?.()
    return current
  }
  function lost(): void {
    for (const receive of disconnects) {
      try { receive() } catch (error) { console.error('[bridge] disconnect listener failed:', error) }
    }
  }
  function dispatch(frame: { kind: string; channel?: string; args?: unknown[] }) {
    if (frame.kind === 'event') {
      waiting.heard(frame.channel, frame.args)
      outbox?.heard(frame.channel, frame.args)
    }
    for (const receive of messages) {
      try { receive(frame) } catch (error) { console.error('[bridge] host frame listener failed', frame.kind, frame.channel, error) }
    }
  }
  function schedule(): void {
    if (stopped || suspended || socket) return
    if (retry.schedule(connect)) options.onState?.('offline')
  }
  function watchSilence(): void {
    liveness.start({
      socket: () => socket ?? null,
      ping() { try { post({ kind: 'send', channel: 'workspace:ping', args: [] }) } catch { /* the close path owns the failure */ } },
      silent(now) { silent = now; options.onSilent?.(now) },
      dead: () => socket?.terminate?.(),
    })
  }
  /** What the network still holds of the old connection may take it long to send. */
  function replace(quiet: SessionSocket): void {
    setTimeout(() => { if (silent && socket === quiet) quiet.terminate?.() }, REPLACE_AFTER_MS)
  }
  function connect(): void {
    if (socket && silent) return replace(socket)
    if (stopped || suspended || socket) return
    retry.cancel()
    retry.dialing()
    options.onState?.('connecting')
    if (stopped || suspended) return
    let current: SessionSocket
    const active = () => !stopped && socket === current
    const end = (code: number) => {
      if (!active()) return
      release()
      clearDeadline()
      retry.lost(code)
      const terminal = code === 4001 || code === 4002 || code === 4008
      stopped = terminal
      lost()
      if (terminal) options.onState?.(code === 4001 ? 'authentication-required' : 'closed')
      else schedule()
    }
    const invalid = () => {
      // The close handshake may stall or report 1006. Retire this generation
      // before another frame or a synthetic close can reach the client.
      try { end(4002) } finally { current.close(4002, 'Invalid host frame') }
    }
    // The host answers the page's wire (workspace:wire) or refuses it: either
    // way a wire neither side reads ends the connection for good.
    const refuse = (refusal: WireRefusal) => {
      if (!active()) return
      release()
      clearDeadline()
      stopped = true
      lost()
      current.close(4002, 'Workspace wire refused')
      options.onState?.('closed')
      options.onWireRefused?.(refusal)
    }
    let ready = false
    const admit = (owner?: unknown) => {
      if (ready) return
      if (outbox && !outbox.open(owner, args => waiting.sent('pty-submit-text', args))) {
        end(4001)
        current.close(4001, 'Workspace account changed')
        return
      }
      ready = true
      clearDeadline()
      retry.armStability()
      options.onState?.('connected')
      if (connectedBefore) dispatch({ kind: 'event', channel: 'bridge:reconnected', args: [] })
      connectedBefore = true
    }
    const accept = readFrames(frame => {
      if (!active()) return
      const f = frame as { kind: string; channel?: string; args?: { id?: unknown }[] }
      if (f.kind === 'event' && f.channel === 'workspace:wire') {
        const wire = readWireAnswer('workspace', f.args?.[0])
        if (!wire.ok) return refuse(wire.refusal)
        admit((frame as { owner?: unknown }).owner)
        if (!active()) return
        if ((frame as { pings?: unknown }).pings === true) watchSilence()
      } else if (f.kind === 'event' && f.channel === 'workspace:wire-refused') {
        const refusal = readWireRefusal(f.args?.[0])
        if (refusal) return refuse(refusal)
      }
      if (f.kind === 'event' && f.channel === 'workspace:pong') return liveness.pong()
      if (f.kind === 'event' && f.channel === 'workspace:files-state' && typeof f.args?.[0]?.id === 'string') {
        options.fileViewIdentity?.set(f.args[0].id)
      }
      dispatch(f)
    }, invalid)
    const listener: SocketListener = {
      open() {
        if (!active()) return
        retry.opened()
        announced = false
        if (!outbox) return admit()
        // Ask for the owner before the renderer syncs. On older hosts the
        // first frame merely restates the default visibility of a new page.
        post({ kind: 'send', channel: 'workspace:chat-visible', args: [true], submissionOwner: true })
      },
      message(raw) {
        if (!active()) return
        outbox?.progress()
        accept(raw.toString())
        if (active()) liveness.heard()
      },
      unreadable() { if (active()) invalid() },
      alive() { /* the WHATWG socket reports no pings */ },
      error() { /* close or connection deadline owns retry */ },
      close(code) { end(code) },
    }
    try { current = factory(url.href, listener) } catch { schedule(); return }
    socket = current
    deadline = setTimeout(() => {
      if (!active() || ready) return
      // Own the transition even when a stalled socket never emits close.
      release()
      current.close()
      retry.lost()
      lost()
      schedule()
    }, SOCKET_OPEN_TIMEOUT_MS)
  }
  function post(frame: unknown) {
    const encoded = encodeFrame(socket, frame, waiting, () => options.fileViewIdentity?.get(), announced)
    if (!encoded || !socket) return
    socket.send(encoded.text)
    if (encoded.request?.kind === 'send') waiting.sent(encoded.request.channel, encoded.request.args)
    announced = encoded.announced
    liveness.sent()
  }

  const api: BridgeSocket = {
    connect,
    check: () => liveness.ask(),
    clearSubmissions: () => outbox?.clear(),
    postMessage(frame) {
      const f = frame as { kind?: string; channel?: string; args?: unknown[] } | null
      if (f?.kind === 'send' && outbox?.remember(f.channel, f.args)) return
      post(frame)
    },
    // UI state lives only in this document; credentials never enter this API.
    getState: () => state,
    setState: value => { state = value },
    onHostMessage(receive) { messages.add(receive); return () => { messages.delete(receive) } },
    onDisconnect(receive) { disconnects.add(receive); return () => { disconnects.delete(receive) } },
    refuses(now) { retry.refused = now },
    suspend() {
      if (stopped || suspended) return
      suspended = true
      retry.cancel()
      clearDeadline()
      const current = release()
      current?.close(1000, 'Page hidden')
      if (current) lost()
    },
    resume() {
      if (stopped || !suspended) return
      suspended = false
      retry.reset()
      connect()
    },
    dispose() {
      stopped = true
      retry.reset()
      clearDeadline()
      const current = release()
      current?.close(1000, 'Page ended')
      if (current) lost()
      messages.clear()
      disconnects.clear()
    },
  }
  return api
}
