// Request, send and event primitives over a host frame port. The same core
// serves the KaminIDE webview (VS Code-style postMessage) and browser sockets:
//   inv(channel, ...args)  → request/response by id  (was ipcRenderer.invoke)
//   snd(channel, ...args)  → fire-and-forget         (was ipcRenderer.send)
//   sub(channel, cb)       → event subscription      (was ipcRenderer.on)
// The host (BridgeHost) turns these back into ipcMain.handle/.on calls and
// pushes `{kind:'event'}` frames for every webContents.send.
import type { HostPort } from './host-port'
import { InvokeDeadline, INVOKE_DEADLINE_MS, MAX_PENDING_INVOKES } from '@kamin/bridge-contracts/invoke-policy'

export type Dispose = () => void
export type EventCallback = (...args: unknown[]) => void
export interface BridgeTransport {
  /** Rejects when the host replies with an error or the port disconnects; never retried. */
  inv(channel: string, ...args: unknown[]): Promise<unknown>
  snd(channel: string, ...args: unknown[]): void
  sub(channel: string, cb: EventCallback): Dispose
  /** Reply ownership identity; not an authentication or cancellation key. */
  readonly generation: string
  /** The native host dispatched this posted frame and gave up on its outcome.
   *  An invoke rejects; a send is published on `transport:undelivered`. */
  undelivered(frame: unknown): void
}
import { joinParts } from '@kamin/bridge-contracts/message-parts'
import { historyDelivery } from './history-delivery'
type Listener = Pick<Window, 'addEventListener'> & Partial<Pick<Window, 'removeEventListener'>>
interface ReplyFrame {
  kind: 'invoke-reply'
  id: number
  generation?: string
  ok: boolean
  result?: unknown
  error?: unknown
  errorCode?: string
}
interface EventFrame {
  kind: 'event'
  channel: string
  args?: unknown[]
}
interface WaitFrame {
  kind: 'invoke-human-wait'
  id: number
  generation: string
  waiting: boolean
}

/** `window` receives window-message frames when the port has no private
 * subscription, and `pagehide` diagnostics. */
export function createBridgeTransport(
  port: HostPort,
  window?: Listener,
  reportFailure: (channel: string, reason: string) => void = () => {},
  batchHistory = false,
): BridgeTransport {
  let seq = 0
  const generation: string = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`
  const recentlySettled = new Map<number, string>()
  function diagnostic(stage: string, id = 0, channel = '', documentGeneration = generation): void {
    const safeId = Number.isSafeInteger(id) && id >= 0 ? id : 0
    const safeChannel = typeof channel === 'string' && channel.length <= 256 ? channel : ''
    const safeGeneration =
      typeof documentGeneration === 'string' && documentGeneration.length <= 256 ? documentGeneration : ''
    try {
      port.postMessage({
        kind: 'invoke-diagnostic',
        stage,
        id: safeId,
        channel: safeChannel,
        generation: safeGeneration,
      })
    } catch {
      /* best-effort diagnostics cannot change invoke outcomes */
    }
  }
  let retired = false
  function failure(channel: string, error: unknown): Error {
    const result = error instanceof Error ? error : new Error(String(error))
    try {
      reportFailure(channel, result.message)
    } catch (notificationError) {
      console.error('[bridge] Could not display command failure', notificationError)
    }
    return result
  }
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void; channel: string; deadline: InvokeDeadline }
  >()
  function abandon(reason: string): void {
    if (!pending.size) return
    const error = failure(
      'connection',
      new Error(`${reason}; ${pending.size} pending commands; operation outcome may be unknown`),
    )
    for (const call of pending.values()) {
      call.deadline.dispose()
      call.reject(error)
    }
    pending.clear()
  }
  const subs = new Map<string, Map<EventCallback, number>>()
  function receive(frame: unknown): void {
    const msg = frame as ReplyFrame | EventFrame | WaitFrame | null
    if (!msg || typeof msg !== 'object') return
    if (msg.kind === 'invoke-human-wait') {
      if (msg.generation === generation && typeof msg.waiting === 'boolean')
        pending.get(msg.id)?.deadline.human(msg.waiting)
    } else if (msg.kind === 'invoke-reply') {
      const p = pending.get(msg.id)
      const otherDocument = msg.generation !== generation
      diagnostic(
        otherDocument
          ? 'renderer-other-document'
          : p
            ? 'renderer-received'
            : recentlySettled.has(msg.id)
              ? 'renderer-duplicate'
              : 'renderer-unknown',
        msg.id,
        p?.channel ?? recentlySettled.get(msg.id) ?? '',
        msg.generation ?? generation,
      )
      if (otherDocument) return
      if (!p) return
      pending.delete(msg.id)
      p.deadline.dispose()
      recentlySettled.set(msg.id, p.channel)
      if (recentlySettled.size > 64) recentlySettled.delete(recentlySettled.keys().next().value!)
      if (msg.ok) p.resolve(msg.result)
      else
        p.reject(
          failure(
            p.channel,
            Object.assign(new Error(String(msg.error ?? 'bridge invoke failed')), { code: msg.errorCode }),
          ),
        )
    } else if (msg.kind === 'event') {
      // An event names its channel; its arguments, when present, are a list. Anything else reaches no listener.
      if (typeof msg.channel === 'string' && (msg.args === undefined || Array.isArray(msg.args))) publish(msg.channel, msg.args ?? [])
      else console.warn('[bridge] dropped a malformed event frame')
    }
  }
  function publish(channel: string, args: unknown[]): void {
    const set = subs.get(channel)
    if (!set) return
    for (const cb of [...set.keys()]) {
      if (retired) break
      try { cb(...args) } catch (error) { console.error('[bridge] handler failed', channel, error) }
    }
  }

  const history = historyDelivery(receive, batchHistory)
  let joined = joinParts(history.accept)
  const accept = (frame: unknown) => { if (!retired) joined(frame) }
  const message = (event: MessageEvent) => accept(event.data)
  const off = port.onHostMessage?.(accept)
  if (!port.onHostMessage) window?.addEventListener('message', message)
  const disconnect = port.onDisconnect?.(() => {
    history.reset()
    joined = joinParts(history.accept)
    abandon('Workspace disconnected')
  })
  window?.addEventListener('pagehide', event => {
    // A cached page resumes with its subscriptions and document generation.
    if (retired) return
    if (event.persisted) return history.reset()
    retired = true
    history.reset()
    diagnostic('renderer-ended')
    abandon('Document retired')
    joined = () => {}
    subs.clear()
    recentlySettled.clear()
    off?.()
    disconnect?.()
    window?.removeEventListener?.('message', message)
  })
  return {
    generation,
    undelivered(frame) {
      const f = frame as {
        kind?: unknown
        id?: unknown
        generation?: unknown
        channel?: unknown
        args?: unknown
      } | null
      if (!f || typeof f !== 'object') return
      if (f.kind === 'invoke' && f.generation === generation && typeof f.id === 'number') {
        const p = pending.get(f.id)
        if (!p) return
        pending.delete(f.id)
        p.deadline.dispose()
        p.reject(failure(p.channel, new Error('KaminIDE did not confirm delivery; operation outcome is unknown')))
      } else if (f.kind === 'send' && typeof f.channel === 'string') {
        const args = Array.isArray(f.args) ? f.args : []
        publish('transport:undelivered', [f.channel, args])
      }
    },
    inv(channel, ...args) {
      if (retired) return Promise.reject(failure(channel, new Error('Document retired; command was not sent')))
      if (pending.size >= MAX_PENDING_INVOKES)
        return Promise.reject(failure(channel, new Error('Invoke capacity limit reached; command was not sent')))
      const id = ++seq
      return new Promise((resolve, reject) => {
        const deadline = new InvokeDeadline(INVOKE_DEADLINE_MS, () => {
          pending.delete(id)
          try {
            port.postMessage({ kind: 'invoke-release', generation, id })
          } catch (error) {
            console.error('[bridge] Could not release expired response ownership', error)
          }
          reject(failure(channel, new Error('Invoke deadline exceeded; operation outcome may be unknown')))
        })
        pending.set(id, { resolve, reject, deadline, channel: channel.length <= 256 ? channel : '' })
        try {
          port.postMessage({ kind: 'invoke', id, channel, args, generation })
          diagnostic('renderer-sent', id, channel)
        } catch (error) {
          pending.delete(id)
          deadline.dispose()
          diagnostic('renderer-send-threw', id, channel)
          reject(failure(channel, error))
        }
      })
    },
    snd(channel, ...args) {
      if (retired) throw failure(channel, new Error('Document retired; command was not sent'))
      port.postMessage({ kind: 'send', channel, args })
    },
    sub(channel, cb) {
      if (channel === 'jsonl-entries') history.flush()
      if (retired) return () => {}
      let set = subs.get(channel)
      if (!set) {
        set = new Map()
        subs.set(channel, set)
      }
      set.set(cb, (set.get(cb) ?? 0) + 1)
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        const count = set.get(cb)!
        if (count > 1) set.set(cb, count - 1)
        else set.delete(cb)
        if (!set.size) subs.delete(channel)
      }
    },
  }
}
