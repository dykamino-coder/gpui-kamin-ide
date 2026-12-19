// `plugins:compatibility`: what each synced plugin gives each engine, as the
// Bridge server reads it from this account's snapshot (sync/plugin-compatibility.ts).
import { BridgeHttp, bridgeHttpBase } from '@kamin/bridge-client/transport/http'
import type { CompatibilityReport } from '@kamin/bridge-contracts/plugin-compatibility'
import { ipcMain } from '@kaminide/host-compat'
import { tokenHash } from '../../sync-namespace'
import { registerHooksIPC, type HooksIpcContext } from './hooks'

/** The server's report, or why it could not be read. */
export async function readPluginCompatibility(
  ctx: HooksIpcContext,
): Promise<CompatibilityReport | { error: string }> {
  const cfg = ctx.configStore.get()
  if (!cfg?.serverUrl || !cfg?.token) return { error: 'Connect to a Bridge server to see what each engine supports.' }
  const token = cfg.token
  try {
    const http = new BridgeHttp(bridgeHttpBase(cfg.serverUrl), undefined, { bearer: () => token, timeoutMs: 15_000 })
    const answer = await http.call('sync.compatibility', { params: { tokenId: tokenHash(token) } })
    if (!answer.ok) {
      const said = (answer.data as { error?: unknown } | null)?.error
      return { error: typeof said === 'string' && said ? said : `The server answered HTTP ${answer.status}.` }
    }
    const report = answer.data as CompatibilityReport | null
    if (!report || !Array.isArray(report.plugins)) return { error: 'The server did not answer with a report.' }
    return report
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** The hooks IPC and the compatibility report, which share the server connection. */
export function registerHooksAndCompatibilityIPC(ctx: HooksIpcContext): void {
  registerHooksIPC(ctx)
  ipcMain.handle('plugins:compatibility', () => readPluginCompatibility(ctx))
}
