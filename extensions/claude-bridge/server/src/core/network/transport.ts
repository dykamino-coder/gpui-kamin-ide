// Effective network settings, shared with launch code rather than inferred from
// an engine's display name. Raw proxy URLs and CA paths stay server-side.
import tls from 'node:tls'
import { getSetting, getSettingSource, injectProxyEnv } from '../config/settings'
import { buildCodexEnv } from '../codex/codex-home'
import { outboundTlsOptions, readCaFile, tlsVerificationEnabled } from '../proxy/outbound-tls'
import type { NetworkRoute } from '../../shared/network-check'

export interface NetworkTransport {
  proxy?: string
  source: string
  noProxy: string
  tlsVerify: boolean
  tlsOptions: () => tls.ConnectionOptions
}

export function claudeUpstreamProxy(): string | undefined {
  return (
    getSetting('httpsProxy') ||
    getSetting('httpProxy') ||
    process.env.https_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.http_proxy ||
    process.env.HTTP_PROXY
  )
}

function proxySource(value: string | undefined): string {
  if (!value) return 'None'
  for (const key of ['httpsProxy', 'httpProxy'] as const) {
    if (getSetting(key) === value) return getSettingSource(key)
  }
  const key = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'ALL_PROXY', 'all_proxy'].find(
    (key) => process.env[key] === value,
  )
  return key ? `Environment: ${key}` : 'CLI environment'
}

export function claudeTransport(): NetworkTransport {
  const upstream = claudeUpstreamProxy()
  // Mirrors claude-launch: an inherited local interception proxy is not fed
  // back into the native MITM. Explicit upstream ProxyAgent ignores NO_PROXY.
  const proxy = upstream && !upstream.startsWith('http://127.0.0.1') ? upstream : undefined
  const inherited =
    process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY
  const selected = proxy || inherited
  const ca = getSetting('caCert')
  return {
    proxy: selected,
    source: proxySource(selected),
    noProxy: proxy ? '' : process.env.no_proxy || process.env.NO_PROXY || '',
    tlsVerify: tlsVerificationEnabled(),
    tlsOptions: () => outboundTlsOptions(ca),
  }
}

export function codexTransport(): NetworkTransport {
  const env = buildCodexEnv({ home: '', injectProxy: injectProxyEnv })
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy
  const ca = env.CODEX_CA_CERTIFICATE || env.SSL_CERT_FILE
  return {
    proxy,
    source: proxySource(proxy),
    noProxy: env.NO_PROXY || env.no_proxy || '',
    tlsVerify: true,
    tlsOptions: () => ({ rejectUnauthorized: true, ca: [...tls.rootCertificates, ...(ca ? readCaFile(ca) : [])] }),
  }
}

export function antigravityTransport(): NetworkTransport {
  const env = { ...process.env } as Record<string, string>
  injectProxyEnv(env)
  const proxy = env.HTTPS_PROXY || env.https_proxy
  const ca = env.AGY_CA_CERT || env.NODE_EXTRA_CA_CERTS
  return {
    proxy,
    source: proxySource(proxy),
    noProxy: env.NO_PROXY || env.no_proxy || '',
    tlsVerify: true,
    tlsOptions: () => ({
      rejectUnauthorized: true,
      ca: [...tls.getCACertificates('system'), ...(ca ? readCaFile(ca) : [])],
    }),
  }
}

export function bridgeTransport(): NetworkTransport {
  const proxy = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY
  const ca = getSetting('caCert')
  return {
    proxy,
    source: proxySource(proxy),
    noProxy: process.env.no_proxy || process.env.NO_PROXY || '',
    tlsVerify: tlsVerificationEnabled(),
    tlsOptions: () => outboundTlsOptions(ca),
  }
}

/** Domain and optional port matching follows the HTTP proxy clients' NO_PROXY
 * convention. DNS is not queried to decide whether a request uses the proxy. */
export function bypassProxy(url: URL, noProxy: string): boolean {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  return noProxy.split(/[\s,]+/).some((raw) => {
    if (!raw) return false
    if (raw === '*') return true
    const match = raw.toLowerCase().match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/)
    if (!match || (match[2] && match[2] !== port)) return false
    const domain = match[1]!.replace(/^\[|\]$/g, '').replace(/^\*?\./, '')
    return host === domain || host.endsWith(`.${domain}`)
  })
}

export function effectiveProxy(transport: NetworkTransport, url: URL): string | undefined {
  return bypassProxy(url, transport.noProxy) ? undefined : transport.proxy
}

export function publicRoute(transport: NetworkTransport, url?: URL): NetworkRoute {
  let address: string | null = null
  if (transport.proxy) {
    try {
      const p = new URL(transport.proxy)
      address = `${p.hostname}:${p.port || (p.protocol === 'https:' ? '443' : '80')}`
    } catch {
      address = 'Invalid proxy address'
    }
  }
  return {
    enabled: !!transport.proxy,
    address,
    source: transport.source,
    applies: !!transport.proxy && (!url || !!effectiveProxy(transport, url)),
    tlsVerify: transport.tlsVerify,
  }
}
