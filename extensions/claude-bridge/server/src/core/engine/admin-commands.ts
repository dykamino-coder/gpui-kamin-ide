import type { EngineDescriptor } from './engine-descriptor'
import { ADMIN_ENGINES } from './engines'
import type { EngineTerminalLaunch } from './admin-driver'
import { CONSOLE_SHELL } from '@kamin/bridge-contracts/dashboard-engines'

/** The console's plain shell: the server user's shell, interactive, in the
 *  console environment every engine CLI gets (terminal-env.ts). */
export function consoleShell(env: NodeJS.ProcessEnv = process.env): EngineTerminalLaunch {
  if (process.platform === 'win32') return { file: env.ComSpec || 'cmd.exe', args: [] }
  return { file: env.SHELL || '/bin/bash', args: ['-i'] }
}

export function registeredAdminEngine(
  id: string,
  registry: readonly EngineDescriptor[] = ADMIN_ENGINES,
): EngineDescriptor {
  const engine = registry.find((entry) => entry.id === id)
  if (!engine) throw new Error(`Unknown engine "${id}"`)
  return engine
}

export async function launchEngineCommand(
  id: string,
  command: string,
  registry: readonly EngineDescriptor[] = ADMIN_ENGINES,
): Promise<EngineTerminalLaunch> {
  if (id === '' && command === CONSOLE_SHELL.launch) return consoleShell()
  const engine = registeredAdminEngine(id, registry)
  const declared = engine.console.commands.some((entry) => 'launch' in entry && entry.launch === command)
  if (!engine.runnable || !declared || !Object.hasOwn(engine.terminal, command)) {
    throw new Error(`Unknown terminal command "${command}" for engine "${id}"`)
  }
  return engine.terminal[command]!()
}
