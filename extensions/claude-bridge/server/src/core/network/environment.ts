// The launchers and diagnostics finish the same environment here. No Bridge
// outbound TLS policy is substituted for a child CLI's trust policy.
import fs from 'node:fs'
import path from 'node:path'
import tls from 'node:tls'
import { mergeLoopbackNoProxy } from '../config/no-proxy'
import { buildCliCaBundle, readCaFile } from '../proxy/outbound-tls'
import { ENGINE_CAPABILITIES } from '@kamin/bridge-contracts/engine-capabilities'
import type { DashboardEngineId } from '@kamin/bridge-contracts/dashboard-engines'
import { sharedInterception, type Interception } from './shared-interception'

export type NetworkEngine = DashboardEngineId
type Environment = Record<string, string | undefined>
export type { Interception }
export function claudeStreamingEnabled(settings: { enabled: boolean }, developmentCli: unknown): boolean {
  return settings.enabled && !developmentCli
}

export function engineNetworkEnvironment(
  kind: NetworkEngine,
  env: Environment,
  interception?: Interception,
): Environment {
  const net = ENGINE_CAPABILITIES[kind].network
  if (
    net.loopbackNoProxy &&
    ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].some((key) => env[key])
  )
    mergeLoopbackNoProxy(env as Record<string, string>)
  const caEnv = net.caEnv[0]
  // 'shared' engines go through the one Bridge proxy when it runs: the corporate
  // proxy, NO_PROXY and CA then apply inside Bridge, as for Claude.
  const via = net.interception === 'shared' ? (interception ?? sharedInterception()) : net.interception && interception
  if (via) {
    const caBundle = buildCliCaBundle(via.caCertPath, env.NODE_EXTRA_CA_CERTS)
    env.HTTPS_PROXY = env.HTTP_PROXY = env.https_proxy = env.http_proxy = `http://127.0.0.1:${via.port}`
    if (net.trust === 'native' && caEnv) env[caEnv] = caBundle
    else {
      env.NODE_EXTRA_CA_CERTS = caBundle
      env.CLAUDE_CODE_PROXY_RESOLVES_HOSTS = '1'
    }
    mergeLoopbackNoProxy(env as Record<string, string>)
  } else if (net.trust === 'native' && caEnv && env.NODE_EXTRA_CA_CERTS && !env[caEnv])
    env[caEnv] = env.NODE_EXTRA_CA_CERTS
  return env
}

// rustls-native-certs treats SSL_CERT_FILE / SSL_CERT_DIR as overrides of the
// platform store, then Codex adds its custom CA. Never inject Mozilla roots.
function nativeRoots(env: Environment): string[] {
  if (!env.SSL_CERT_FILE && !env.SSL_CERT_DIR) return tls.getCACertificates('system')
  const roots: string[] = []
  const add = (file: string) => {
    try {
      if (!fs.statSync(file).isFile()) return
      roots.push(...readCaFile(file))
    } catch {
      /* native loader skips invalid entries */
    }
  }
  if (env.SSL_CERT_FILE) add(env.SSL_CERT_FILE)
  for (const directory of env.SSL_CERT_DIR?.split(path.delimiter) || []) {
    try {
      for (const entry of fs.readdirSync(directory)) add(path.join(directory, entry))
    } catch {
      /* unavailable directory */
    }
  }
  return roots
}

export function engineTlsOptions(kind: NetworkEngine, env: Environment): tls.ConnectionOptions {
  const net = ENGINE_CAPABILITIES[kind].network
  if (net.trust === 'node')
    return {
      rejectUnauthorized: env.NODE_TLS_REJECT_UNAUTHORIZED !== '0',
      ca: [
        ...tls.getCACertificates('default'),
        ...(env.NODE_EXTRA_CA_CERTS ? readCaFile(env.NODE_EXTRA_CA_CERTS) : []),
      ],
    }
  const extra = firstSet(env, net.caEnv)
  return { rejectUnauthorized: true, ca: [...nativeRoots(env), ...(extra ? readCaFile(extra) : [])] }
}

export function engineProxy(kind: NetworkEngine, env: Environment): string | undefined {
  return firstSet(env, ENGINE_CAPABILITIES[kind].network.proxyEnv)
}

/** The CLI verifies upstream TLS: Node's NODE_TLS_REJECT_UNAUTHORIZED=0 turns
 *  it off only for a CLI on Node's trust. */
export function engineTlsVerify(kind: NetworkEngine, env: Environment): boolean {
  return ENGINE_CAPABILITIES[kind].network.trust !== 'node' || env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'
}

function firstSet(env: Environment, keys: readonly string[]): string | undefined {
  for (const key of keys) if (env[key]) return env[key]
  return undefined
}
