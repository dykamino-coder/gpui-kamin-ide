// One interception lifecycle for real CLI launches and credential-free checks.
import { engineNetworkEnvironment } from './environment'
import type { NativeMitmOptions } from '../proxy/mitm-options'
import { startNativeMitm } from '../proxy/native-mitm'
import { claudeUpstreamProxy } from './transport'

export async function startClaudeNetworkProxy(
  env: Record<string, string>,
  options: Omit<NativeMitmOptions, 'upstreamProxyUrl'>,
) {
  const upstream = claudeUpstreamProxy()
  const proxy = await startNativeMitm({
    ...options,
    upstreamProxyUrl: upstream && !upstream.startsWith('http://127.0.0.1') ? upstream : undefined,
  })
  try {
    engineNetworkEnvironment('claude', env, proxy)
  } catch (error) {
    await proxy.stop()
    throw error
  }
  return proxy
}
