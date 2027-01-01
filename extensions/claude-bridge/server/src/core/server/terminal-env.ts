import { defaultCodexHome } from '../codex/codex-home'
import { engineNetworkEnvironment, type NetworkEngine } from '../network/environment'
import { sharedInterception } from '../network/shared-interception'
import { ENGINE_CAPABILITIES } from '@kamin/bridge-contracts/engine-capabilities'
import { injectProxyEnv } from '../config/settings'
import { ANTIGRAVITY_HOME_ENV, defaultAntigravityHome } from '../pty/antigravity-home'

/**
 * Keep the login shell's HOME, but always use Bridge's shared Codex account.
 * Every engine's CLI runs here (`codex login`, `agy login`), so the shell gets
 * each engine's network environment from the one function Bridge's own
 * processes use: the proxy bypass and the dashboard CA under each engine's own
 * trust variable (`injectProxy` is replaceable only for unit tests).
 */
export function terminalEnv(
  base: NodeJS.ProcessEnv = process.env,
  home = defaultCodexHome(base),
  injectProxy: (env: Record<string, string>) => void = injectProxyEnv,
): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(base).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_SESSION
  injectProxy(env)
  // One environment serves every CLI, so a proxy set for one engine is used by all of
  // them: each has to trust its certificate.
  const interception = sharedInterception()
  for (const engine of Object.keys(ENGINE_CAPABILITIES) as NetworkEngine[])
    engineNetworkEnvironment(engine, env, interception)
  env.CODEX_HOME = home
  // The Antigravity login command (antigravity-descriptor.ts loginCommand) signs in inside
  // this shared server home, never the shell's own HOME.
  env[ANTIGRAVITY_HOME_ENV] = defaultAntigravityHome(base)
  return env
}
