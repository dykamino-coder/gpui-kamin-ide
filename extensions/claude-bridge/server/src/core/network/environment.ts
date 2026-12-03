// The launchers and diagnostics finish the same environment here. No Bridge
// outbound TLS policy is substituted for a child CLI's trust policy.
import fs from 'node:fs'
import path from 'node:path'
import tls from 'node:tls'
import { mergeLoopbackNoProxy } from '../config/no-proxy'
import { buildCliCaBundle, readCaFile } from '../proxy/outbound-tls'

export type NetworkEngine = 'claude' | 'codex' | 'antigravity'
type Environment = Record<string, string | undefined>
export interface Interception {
  port: number
  caCertPath: string
}
export function claudeStreamingEnabled(settings: { enabled: boolean }, developmentCli: unknown): boolean {
  return settings.enabled && !developmentCli
}

export function engineNetworkEnvironment(
  kind: NetworkEngine,
  env: Environment,
  interception?: Interception,
): Environment {
  if (kind === 'codex') {
    if (['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].some((key) => env[key]))
      mergeLoopbackNoProxy(env as Record<string, string>)
    if (env.NODE_EXTRA_CA_CERTS && !env.CODEX_CA_CERTIFICATE) env.CODEX_CA_CERTIFICATE = env.NODE_EXTRA_CA_CERTS
  }
  if (kind === 'antigravity' && env.NODE_EXTRA_CA_CERTS && !env.AGY_CA_CERT) env.AGY_CA_CERT = env.NODE_EXTRA_CA_CERTS
  if (kind === 'claude' && interception) {
    const caBundle = buildCliCaBundle(interception.caCertPath, env.NODE_EXTRA_CA_CERTS)
    env.HTTPS_PROXY = env.HTTP_PROXY = env.https_proxy = env.http_proxy = `http://127.0.0.1:${interception.port}`
    env.NODE_EXTRA_CA_CERTS = caBundle
    env.CLAUDE_CODE_PROXY_RESOLVES_HOSTS = '1'
    mergeLoopbackNoProxy(env as Record<string, string>)
  }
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
  if (kind === 'claude')
    return {
      rejectUnauthorized: env.NODE_TLS_REJECT_UNAUTHORIZED !== '0',
      ca: [
        ...tls.getCACertificates('default'),
        ...(env.NODE_EXTRA_CA_CERTS ? readCaFile(env.NODE_EXTRA_CA_CERTS) : []),
      ],
    }
  const extra = kind === 'codex' ? env.CODEX_CA_CERTIFICATE || env.SSL_CERT_FILE : env.AGY_CA_CERT
  return { rejectUnauthorized: true, ca: [...nativeRoots(env), ...(extra ? readCaFile(extra) : [])] }
}

export function engineProxy(kind: NetworkEngine, env: Environment): string | undefined {
  if (kind === 'claude') return env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY
  return env.HTTPS_PROXY || env.https_proxy || (kind === 'codex' ? env.ALL_PROXY || env.all_proxy : undefined)
}
