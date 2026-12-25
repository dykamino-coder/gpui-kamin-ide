// One connection to the workspace host at a time, and the subscriptions that
// outlive it: they are attached again to the socket of the next one.
import { deferred } from './deferred'
import { createBrowserSocket, type BridgeSocket, type BridgeSocketOptions, type ConnectionState } from './socket'
import { createBridgeTransport, type BridgeTransport, type Dispose } from './transport'

type Listener = (...args: unknown[]) => void

/** Calls and subscriptions by channel name. */
export interface ChannelPort {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>
  on(channel: string, listener: Listener): Dispose
}

interface ConnectionHost extends Omit<BridgeSocketOptions, 'onState'> {
  /** The port the transport reads and writes instead of the bare socket. */
  port(socket: BridgeSocket): Parameters<typeof createBridgeTransport>[0]
  /** Nothing is connected now. */
  lost(): void
  /** The connection is over for good: what it told is out of date. */
  over(): void
}

export function hostConnection({ port, lost, over, ...socketOptions }: ConnectionHost) {
  const stateListeners = new Set<(state: ConnectionState) => void>()
  let state: ConnectionState = 'closed'
  let socket: BridgeSocket | undefined
  let transport: BridgeTransport | undefined
  let opening: ReturnType<typeof deferred<void>> | undefined
  const subscriptions = new Set<{ channel: string; listener: Listener; dispose?: Dispose }>()

  function detach(): void {
    over()
    const current = socket
    socket = undefined
    transport = undefined
    for (const entry of subscriptions) {
      entry.dispose?.()
      entry.dispose = undefined
    }
    current?.dispose()
  }

  function setState(next: ConnectionState): void {
    if (next !== 'connected') lost()
    state = next
    const ended = next === 'authentication-required' || next === 'closed'
    // Terminal states: the next connect() opens a new socket (after sign-in).
    if (ended && socket) detach()
    if (next === 'connected') opening?.resolve()
    else if (ended) opening?.reject(new Error(next === 'closed' ? 'Workspace connection closed' : 'Workspace sign-in required'))
    if (ended || next === 'connected') opening = undefined
    for (const listener of [...stateListeners]) {
      try {
        listener(next)
      } catch {
        /* observers cannot stop delivery */
      }
    }
  }

  function live(): BridgeTransport {
    if (!transport || state !== 'connected') throw new Error('Disconnected from KBridge; the request was not sent')
    return transport
  }

  return {
    get state() {
      return state
    },
    live,
    onState(listener: (state: ConnectionState) => void): Dispose {
      stateListeners.add(listener)
      return () => void stateListeners.delete(listener)
    },
    connect(): Promise<void> {
      if (state === 'connected') return Promise.resolve()
      if (opening) return opening.promise
      opening = deferred<void>()
      const ready = opening.promise
      if (!socket) {
        socket = createBrowserSocket({ ...socketOptions, onState: setState })
        transport = createBridgeTransport(port(socket))
        for (const entry of subscriptions) entry.dispose = transport.sub(entry.channel, entry.listener)
        socket.connect()
      }
      return ready
    },
    disconnect(): void {
      detach()
      setState('closed')
    },
    async invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
      return live().inv(channel, ...args) as Promise<T>
    },
    on(channel: string, listener: Listener): Dispose {
      const entry: { channel: string; listener: Listener; dispose?: Dispose } = { channel, listener }
      subscriptions.add(entry)
      entry.dispose = transport?.sub(channel, listener)
      return () => {
        entry.dispose?.()
        subscriptions.delete(entry)
      }
    },
  }
}
