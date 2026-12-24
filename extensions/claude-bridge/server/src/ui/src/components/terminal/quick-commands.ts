import type {
  DashboardEngine,
  DashboardEngineId,
  EngineConsoleCommand,
} from '@kamin/bridge-contracts/dashboard-engines'
export type TerminalEngine = DashboardEngineId
export type QuickCommand = EngineConsoleCommand | { label: string; icon: string; exit: true }
export const STATUS_LABEL = {
  idle: 'Terminal',
  connecting: 'Connecting...',
  connected: 'Running',
  disconnected: 'Disconnected',
}

// The dashboard's block-letter banner, composed from the selected registry title.
const bannerLetters: Record<string, string> = {
  A: ' █████╗ /██╔══██╗/███████║/██╔══██║/██║  ██║/╚═╝  ╚═╝',
  B: '██████╗ /██╔══██╗/██████╔╝/██╔══██╗/██████╔╝/╚═════╝ ',
  C: ' ██████╗/██╔════╝/██║     /██║     /╚██████╗/ ╚═════╝',
  D: '██████╗ /██╔══██╗/██║  ██║/██║  ██║/██████╔╝/╚═════╝ ',
  E: '███████╗/██╔════╝/█████╗  /██╔══╝  /███████╗/╚══════╝',
  F: '███████╗/██╔════╝/█████╗  /██╔══╝  /██║     /╚═╝     ',
  G: ' ██████╗ /██╔════╝ /██║  ███╗/██║   ██║/╚██████╔╝/ ╚═════╝ ',
  H: '██╗  ██╗/██║  ██║/███████║/██╔══██║/██║  ██║/╚═╝  ╚═╝',
  I: '██╗/██║/██║/██║/██║/╚═╝',
  J: '     ██╗/     ██║/     ██║/██   ██║/╚█████╔╝/ ╚════╝ ',
  K: '██╗  ██╗/██║ ██╔╝/█████╔╝ /██╔═██╗ /██║  ██╗/╚═╝  ╚═╝',
  L: '██╗     /██║     /██║     /██║     /███████╗/╚══════╝',
  M: '███╗   ███╗/████╗ ████║/██╔████╔██║/██║╚██╔╝██║/██║ ╚═╝ ██║/╚═╝     ╚═╝',
  N: '███╗   ██╗/████╗  ██║/██╔██╗ ██║/██║╚██╗██║/██║ ╚████║/╚═╝  ╚═══╝',
  O: ' ██████╗ /██╔═══██╗/██║   ██║/██║   ██║/╚██████╔╝/ ╚═════╝ ',
  P: '██████╗ /██╔══██╗/██████╔╝/██╔═══╝ /██║     /╚═╝     ',
  Q: ' ██████╗ /██╔═══██╗/██║   ██║/██║▄▄ ██║/╚██████╔╝/ ╚══▀▀═╝ ',
  R: '██████╗ /██╔══██╗/██████╔╝/██╔══██╗/██║  ██║/╚═╝  ╚═╝',
  S: '███████╗/██╔════╝/███████╗/╚════██║/███████║/╚══════╝',
  T: '████████╗/╚══██╔══╝/   ██║   /   ██║   /   ██║   /   ╚═╝   ',
  U: '██╗   ██╗/██║   ██║/██║   ██║/██║   ██║/╚██████╔╝/ ╚═════╝ ',
  V: '██╗   ██╗/██║   ██║/██║   ██║/╚██╗ ██╔╝/ ╚████╔╝ /  ╚═══╝  ',
  W: '██╗    ██╗/██║    ██║/██║ █╗ ██║/██║███╗██║/╚███╔███╔╝/ ╚══╝╚══╝ ',
  X: '██╗  ██╗/╚██╗██╔╝/ ╚███╔╝ / ██╔██╗ /██╔╝ ██╗/╚═╝  ╚═╝',
  Y: '██╗   ██╗/╚██╗ ██╔╝/ ╚████╔╝ /  ╚██╔╝  /   ██║   /   ╚═╝   ',
  Z: '███████╗/╚══███╔╝/  ███╔╝ / ███╔╝  /███████╗/╚══════╝',
  ' ': '    /    /    /    /    /    ',
}

export function terminalTitleBanner(title: string): string {
  const letters = [...title.toUpperCase()].map((letter) => {
    const rows = bannerLetters[letter]?.split('/') ?? [letter, '', '', '', '', '']
    const width = Math.max(...rows.map((row) => row.length))
    return rows.map((row) => row.padEnd(width))
  })
  return Array.from({ length: 6 }, (_, row) => letters.map((letter) => letter[row]).join(' ')).join('\n')
}

export function terminalEngines(engines: DashboardEngine[]): DashboardEngine[] {
  return engines.filter((engine) => engine.enabled && engine.runnable && engine.console.commands.length > 0)
}

export function quickCommands(engine: DashboardEngine | undefined): QuickCommand[] {
  return [...(engine?.console.commands ?? []), { label: 'Exit', icon: 'fa-solid fa-xmark', exit: true }]
}

/** Account mutations use the selected engine's server driver. */
export async function engineAccountAction(
  engine: string,
  action: 'login' | 'logout',
  api: {
    startEngineLogin(id: string): Promise<unknown>
    logoutEngine(id: string): Promise<unknown>
    getEngineAccount(id: string, force: boolean): Promise<unknown>
  },
): Promise<void> {
  try {
    await (action === 'login' ? api.startEngineLogin(engine) : api.logoutEngine(engine))
  } finally {
    await api.getEngineAccount(engine, true)
  }
}
