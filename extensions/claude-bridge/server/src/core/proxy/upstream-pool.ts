// The connections of every session's proxy to the model API: one undici
// dispatcher per (proxy, CA bundle), so consecutive requests reuse sockets.
// ECONNRESET on a request retires its dispatcher and the next one opens a fresh
// TCP socket, as Claude Code's `disableKeepAlive()` does.
import type { Dispatcher } from 'undici'
import { warnLog } from '../logging'
import { createOutboundDispatcher } from './outbound-tls'

export interface UpstreamPool {
  key: string
  dispatcher: Dispatcher
  generation: number
}
let current: UpstreamPool | null = null
let dispatcherGeneration = 0
let dispatcherResets = 0
let staleDispatcherResets = 0
let dispatcherAcquisition: Promise<unknown> = Promise.resolve()

export function acquirePool(proxyUrl: string | undefined): Promise<UpstreamPool> {
  const acquisition = dispatcherAcquisition.then(() => openPool(proxyUrl))
  // A failed configuration must not poison subsequent acquisitions.
  dispatcherAcquisition = acquisition.catch(() => undefined)
  return acquisition
}

async function openPool(proxyUrl: string | undefined): Promise<UpstreamPool> {
  const { getSetting } = await import('../config/settings')
  const caPath = getSetting('caCert')
  const key = (proxyUrl || 'direct') + '|' + (caPath || '')
  if (current && current.key === key) return current

  // No await between comparison, creation and publication: this is one serialized
  // transaction on the event loop. Draining an old pool must not block or race
  // concurrent acquisitions (close can wait for long-running neighbor requests).
  const dispatcher = createOutboundDispatcher(caPath, proxyUrl)
  if (current) retirePool(current, 'configuration-change')
  current = { key, dispatcher, generation: ++dispatcherGeneration }
  warnLog('[mitm][pool] created', { generation: dispatcherGeneration, dispatcherResets, staleDispatcherResets })
  return current
}

/** Clear the cached dispatcher after a trust change. Called from settings.ts
 *  when the user uploads a new CA cert through the Settings UI. */
export function resetExtraTrustRoots(): void {
  if (current) retirePool(current, 'trust-change')
}

export function retirePoolOnReset(err: unknown, used: UpstreamPool): void {
  const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') {
    retirePool(used, code)
  }
}

/** Compare-and-swap eviction: late errors from a draining pool cannot retire
 *  the replacement serving other sessions. Clear before starting graceful drain. */
export function retirePool(used: UpstreamPool, reason: string): void {
  if (current !== used) {
    staleDispatcherResets++
    warnLog('[mitm][pool] stale reset ignored', {
      generation: used.generation,
      currentGeneration: current?.generation,
      reason,
      dispatcherResets,
      staleDispatcherResets,
    })
    return
  }
  current = null
  dispatcherResets++
  warnLog('[mitm][pool] reset', { generation: used.generation, reason, dispatcherResets, staleDispatcherResets })
  void used.dispatcher.close().catch(() => {
    /* already closed */
  })
}
