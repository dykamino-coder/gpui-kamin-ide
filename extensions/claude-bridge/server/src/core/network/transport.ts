// Effective CLI environment and a probe-owned streaming-proxy lifecycle.
import tls from 'node:tls'
import { getSetting, getSettingSource, injectProxyEnv } from '../config/settings'
import { buildCodexEnv } from '../codex/codex-home'
import { outboundTlsOptions, tlsVerificationEnabled } from '../proxy/outbound-tls'
import {
  claudeStreamingEnabled,
  engineNetworkEnvironment,
  engineProxy,
  engineTlsOptions,
  engineTlsVerify,
  type NetworkEngine,
} from './environment'
import { DEFAULT_STREAMING_SETTINGS } from '../proxy/streaming-settings'
import { devCli } from '../pty/dev-cli'
import type { NetworkRoute } from '../../shared/network-check'

export interface NetworkTransport {
  proxy?: string
  source: string
  noProxy: string
  tlsVerify: boolean
  tlsOptions: () => tls.ConnectionOptions
  chain?: string
  open?: () => Promise<{ transport: NetworkTransport; close: () => Promise<void> }>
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
  for (const key of ['httpsProxy', 'httpProxy'] as const) if (getSetting(key) === value) return getSettingSource(key)
  const key = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'ALL_PROXY', 'all_proxy'].find(
    (key) => process.env[key] === value,
  )
  return key ? `Environment: ${key}` : 'CLI environment'
}

function fromEnvironment(kind: NetworkEngine, env: Record<string, string | undefined>): NetworkTransport {
  engineNetworkEnvironment(kind, env)
  const proxy = engineProxy(kind, env)
  return {
    proxy,
    source: proxySource(proxy),
    noProxy: env.NO_PROXY || env.no_proxy || '',
    tlsVerify: engineTlsVerify(kind, env),
    tlsOptions: () => engineTlsOptions(kind, env),
  }
}

export async function claudeTransport(): Promise<NetworkTransport> {
  const env = { ...process.env } as Record<string, string>
  injectProxyEnv(env)
  const direct = fromEnvironment('claude', env)
  // Admin diagnostics use the server's default streaming setting, not another
  // user's token-specific preference. The scope is explicit in the route.
  const developmentCli = devCli()
  const scope = `server default; per-user streaming preferences may differ${developmentCli ? '; development CLI bypasses streaming' : ''}`
  if (!claudeStreamingEnabled(DEFAULT_STREAMING_SETTINGS, developmentCli))
    return { ...direct, chain: `CLI → ${publicRoute(direct).address || 'direct'} (${scope})` }
  const upstream = claudeUpstreamProxy()
  const upstreamRoute = publicRoute({ ...direct, proxy: upstream })
  const chain = `CLI → local streaming proxy → ${upstreamRoute.address || 'direct'} (upstream TLS verification ${tlsVerificationEnabled() ? 'on' : 'off'}; ${scope})`
  return {
    ...direct,
    chain,
    open: async () => {
      const { startClaudeNetworkProxy } = await import('./claude-proxy')
      const checkEnv = { ...env }
      const handle = await startClaudeNetworkProxy(checkEnv, {
        ptySessionId: 'network-check',
        onEntryUpdate: () => {},
        redirect: 'manual',
      })
      return {
        transport: { ...fromEnvironment('claude', checkEnv), source: direct.source, chain },
        close: () => handle.stop(),
      }
    },
  }
}

export function codexTransport(): NetworkTransport {
  return fromEnvironment('codex', buildCodexEnv({ home: '', injectProxy: injectProxyEnv }))
}

export function antigravityTransport(): NetworkTransport {
  const env = { ...process.env } as Record<string, string>
  injectProxyEnv(env)
  const route = fromEnvironment('antigravity', env)
  if (env.AGY_LLM_GATEWAY_PROXY_URL) route.source = 'Environment: AGY_LLM_GATEWAY_PROXY_URL'
  else if (!route.proxy && (env.HTTP_PROXY || env.http_proxy))
    route.chain = 'Antigravity CLI → direct (HTTPS_PROXY is unset)'
  return route
}

export function bridgeTransport(): NetworkTransport {
  const proxy = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY
  return {
    proxy,
    source: proxySource(proxy),
    noProxy: process.env.no_proxy || process.env.NO_PROXY || '',
    tlsVerify: tlsVerificationEnabled(),
    tlsOptions: () => outboundTlsOptions(getSetting('caCert')),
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
    chain:
      url && transport.proxy && !effectiveProxy(transport, url) ? 'CLI → direct (NO_PROXY bypass)' : transport.chain,
  }
}
