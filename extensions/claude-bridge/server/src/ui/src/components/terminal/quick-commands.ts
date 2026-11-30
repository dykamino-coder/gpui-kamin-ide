import type { DashboardEngine, DashboardEngineId, EngineConsoleCommand } from '../../../../shared/dashboard-engines'
export type { CodexTerminalCommand } from '../../../../shared/dashboard-engines'
export type TerminalEngine = DashboardEngineId
export type QuickCommand = EngineConsoleCommand

export function terminalEngines(engines: DashboardEngine[]): DashboardEngine[] {
  return engines.filter((engine) => engine.enabled && engine.runnable && engine.console.commands.length > 0)
}

export function quickCommands(engine: DashboardEngine | undefined): QuickCommand[] {
  return engine?.console.commands ?? []
}

/** Auth mutations deliberately use the shared app-server, never terminal input. */
export async function codexAccountAction(
  action: 'login' | 'logout',
  api: {
    startCodexLogin(): Promise<unknown>
    logoutCodex(): Promise<unknown>
    getCodexAccount(force: boolean): Promise<unknown>
  },
): Promise<void> {
  try {
    await (action === 'login' ? api.startCodexLogin() : api.logoutCodex())
  } finally {
    await api.getCodexAccount(true)
  }
}
