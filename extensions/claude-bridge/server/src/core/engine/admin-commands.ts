import { ADMIN_ENGINES, type EngineDescriptor } from './engines'
import type { EngineTerminalLaunch } from './admin-driver'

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
  const engine = registeredAdminEngine(id, registry)
  const declared = engine.console.commands.some((entry) => 'launch' in entry && entry.launch === command)
  if (!engine.runnable || !declared || !Object.hasOwn(engine.terminal, command)) {
    throw new Error(`Unknown terminal command "${command}" for engine "${id}"`)
  }
  return engine.terminal[command]!()
}
