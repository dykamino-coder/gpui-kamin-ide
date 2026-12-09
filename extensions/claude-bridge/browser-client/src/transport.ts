// Request, send and event primitives over a host frame port. The same core
// serves the KaminIDE webview (VS Code-style postMessage) and browser sockets:
//   inv(channel, ...args)  → request/response by id  (was ipcRenderer.invoke)
//   snd(channel, ...args)  → fire-and-forget         (was ipcRenderer.send)
//   sub(channel, cb)       → event subscription      (was ipcRenderer.on)
// The host (BridgeHost) turns these back into ipcMain.handle/.on calls and
// pushes `{kind:'event'}` frames for every webContents.send.
import type { HostPort } from './socket'
import { InvokeDeadline, INVOKE_DEADLINE_MS, MAX_PENDING_INVOKES } from './invoke-policy'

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
import { joinParts } from './parts'

type Listener = Pick<Window, 'addEventListener'>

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
  window?.addEventListener('pagehide', () => {
    retired = true
    diagnostic('renderer-ended')
    abandon('Document retired')
  })
  const subs = new Map<string, Set<EventCallback>>()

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
      const set = subs.get(msg.channel)
      if (!set) return
      const args = Array.isArray(msg.args) ? msg.args : []
      for (const cb of [...set]) {
        try {
          cb(...args)
        } catch (err) {
          console.error(`[bridge] handler for ${msg.channel} threw`, err)
        }
      }
    }
  }

  // A message larger than one post arrives in parts (parts.ts).
  const joined = joinParts(receive)
  if (port.onHostMessage) port.onHostMessage(joined)
  else window?.addEventListener('message', (event: Event) => joined((event as MessageEvent).data))
  port.onDisconnect?.(() => {
    // The host may already have executed a mutation. Reject without replaying it
    // or implying cancellation; reconnect only restores read snapshots/events.
    abandon('Workspace disconnected')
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
        for (const cb of [...(subs.get('transport:undelivered') ?? [])]) {
          try {
            cb(f.channel, args)
          } catch (err) {
            console.error('[bridge] undelivered handler threw', err)
          }
        }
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
      port.postMessage({ kind: 'send', channel, args })
    },
    sub(channel, cb) {
      let set = subs.get(channel)
      if (!set) {
        set = new Set()
        subs.set(channel, set)
      }
      set.add(cb)
      return () => {
        set?.delete(cb)
      }
    },
  }
}
