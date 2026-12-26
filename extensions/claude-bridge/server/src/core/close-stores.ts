// What the server holds open besides its chats, closed once they have ended.
// One that fails does not keep the others open.
import { shutdownCodexRuntime } from './codex/codex-runtime'
import { LogIndex } from './conversation/log-index'
import { warnLog } from './logging'
import { closeDb } from './stats/database/lifecycle'

const stores: Array<[string, () => unknown]> = [
  // A log index left open is checked in full when its chat opens next.
  ['log indexes', () => LogIndex.closeAll()],
  // The shared codex app-server, one per server.
  ['codex app-server', shutdownCodexRuntime],
  // The DuckDB connection pool.
  ['database', closeDb],
]

export async function closeStores(): Promise<void> {
  for (const [name, close] of stores) {
    try {
      await close()
    } catch (error) {
      warnLog('Shutdown: not closed', { name, error: String(error) })
    }
  }
}
