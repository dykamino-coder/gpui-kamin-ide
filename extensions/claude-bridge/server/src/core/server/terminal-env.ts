import path from 'node:path'
import { applyCodexNetworkEnv, defaultCodexHome } from '../codex/codex-home'
import { injectProxyEnv } from '../config/settings'
import { ANTIGRAVITY_HOME_ENV, defaultAntigravityHome } from '../pty/antigravity-home'

/**
 * Keep the login shell's HOME, but always use Bridge's shared Codex account.
 * `codex login` runs here, so the shell gets the same proxy bypass and CA as
 * the Bridge codex child (`injectProxy` is replaceable only for unit tests).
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
  applyCodexNetworkEnv(env)
  env.CODEX_HOME = home
  // The Antigravity login command (engines.ts loginCommand) signs in inside
  // this shared server home, never the shell's own HOME.
  env[ANTIGRAVITY_HOME_ENV] = defaultAntigravityHome(base)
  // The account volume can contain an older self-installed CLI. Manual shell
  // commands must resolve the same image binary as the managed chat launcher.
  if (env.BRIDGE_AGY_CLI && path.isAbsolute(env.BRIDGE_AGY_CLI)) {
    env.PATH = [path.dirname(env.BRIDGE_AGY_CLI), env.PATH].filter(Boolean).join(path.delimiter)
    env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  }
  return env
}
