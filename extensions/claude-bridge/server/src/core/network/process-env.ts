// The environment of a process Bridge starts for an engine (its CLI's auth
// status, usage capture, startup check): the settings' proxy and CA, then the
// engine's own network environment (environment.ts), the same as its sessions.
import { injectProxyEnv } from '../config/settings'
import { engineNetworkEnvironment, type NetworkEngine } from './environment'

export function engineProcessEnv(
  kind: NetworkEngine,
  base: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(base)) if (value !== undefined) env[name] = value
  Object.assign(env, extra)
  injectProxyEnv(env)
  engineNetworkEnvironment(kind, env)
  return env
}
