// Names the proxy that re-signs TLS when an engine reports an untrusted chain:
// the classifier recognises the raw message of any engine, and the chain the
// corporate route presents for that engine's host supplies issuer and subject.
import { untrustedChain, untrustedProxyText } from '@kamin/bridge-contracts/tls-trust'
import { getSetting } from '../config/settings'
import { ADMIN_ENGINES } from '../engine/engines'
import { outboundTlsOptions } from '../proxy/outbound-tls'
import { probeAddress } from './probe'
import { claudeUpstreamProxy, type NetworkTransport } from './transport'

const TTL_MS = 5 * 60_000
const cache = new Map<string, { at: number; text: string }>()

/** Bridge's own upstream route: what the corporate proxy presents, whoever asks. */
function upstreamRoute(): NetworkTransport {
  return {
    proxy: claudeUpstreamProxy(),
    source: 'Settings',
    noProxy: getSetting('noProxy') || process.env.NO_PROXY || process.env.no_proxy || '',
    tlsVerify: true,
    tlsOptions: () => ({ ...outboundTlsOptions(getSetting('caCert')), rejectUnauthorized: true }),
  }
}

/** The person-facing cause for an engine message, or null when it is not an untrusted chain. */
export async function trustCause(engineId: string, message: string | null | undefined): Promise<string | null> {
  const found = untrustedChain(message)
  if (!found) return null
  if (found.issuer) return untrustedProxyText({ issuer: found.issuer })
  const hit = cache.get(engineId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.text
  let text = untrustedProxyText()
  try {
    const engine = ADMIN_ENGINES.find((entry) => entry.id === engineId)
    const endpoint = (await engine?.network.endpoints())?.find(
      (entry) => entry.actor === 'server' && entry.url.startsWith('https:'),
    )
    if (endpoint) {
      const result = await probeAddress(endpoint, upstreamRoute(), undefined, 5_000)
      if (result.certificate) text = untrustedProxyText(result.certificate)
    }
  } catch {
    /* the generic cause stays */
  }
  cache.set(engineId, { at: Date.now(), text })
  return text
}
