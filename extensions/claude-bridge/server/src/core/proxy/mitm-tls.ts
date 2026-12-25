// The certificate the CLI sees for a host: a leaf minted from the bridge CA.
import * as tls from 'node:tls'
import { warnLog } from '../logging'
import { BoundedMap } from '../utils/bounded-map'
import { registeredTimers } from '../utils/registered-timers'
import { runtimeCounter } from '../utils/runtime-counters'
import type { getOrCreateBridgeCA } from './ca-store'
import { mintLeafCert } from './leaf-cert'
import { ANTHROPIC_HOST } from './mitm-exchange'

const { clearTimeout, setTimeout } = registeredTimers('core.proxy.mitm-tls')
const MINT_TIMEOUT_MS = 8_000

// One SecureContext per host, so an OpenSSL SSL_CTX is not rebuilt on EVERY
// handshake: every session's CLI hits the same host with the same leaf cert.
// A changed certificate invalidates the host's context.
const contexts = new BoundedMap<string, { certPem: string; ctx: tls.SecureContext }>(256)
runtimeCounter('secureContexts', () => contexts.size)

type BridgeCA = Awaited<ReturnType<typeof getOrCreateBridgeCA>>
type SniAnswer = (error: Error | null, ctx?: tls.SecureContext) => void

async function hostContext(host: string, ca: BridgeCA): Promise<tls.SecureContext> {
  const { certPem, keyPem } = await mintLeafCert(host, ca)
  const known = contexts.get(host)
  if (known?.certPem === certPem) return known.ctx
  const ctx = tls.createSecureContext({ cert: certPem, key: keyPem })
  contexts.set(host, { certPem, ctx })
  return ctx
}

/** The SNI answer of a session's TLS server. A mint that never ends (e.g.
 *  entropy starvation on a fresh container) would stall the handshake forever
 *  and pin the socket's fd: it fails after 8 s so the CLI can retry. */
export function leafContexts(ca: BridgeCA, sessionId: string): (sni: string, answer: SniAnswer) => void {
  return (sni, answer) => {
    const host = sni || ANTHROPIC_HOST
    let settled = false
    const settle: SniAnswer = (error, ctx) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      answer(error, ctx)
    }
    const timer = setTimeout(() => settle(new Error('cert minting timed out')), MINT_TIMEOUT_MS)
    hostContext(host, ca).then(
      (ctx) => settle(null, ctx),
      (error) => {
        if (!settled) warnLog('[mitm] cert minting failed', { sessionId, host, error: String(error) })
        settle(error as Error)
      },
    )
  }
}
