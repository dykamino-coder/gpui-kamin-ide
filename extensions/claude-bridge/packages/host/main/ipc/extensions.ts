import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { ExtensionAsk } from '@kamin/bridge-contracts/extension-item'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { onExtensionsTouched } from '../extensions/changes'
import { Extensions } from '../extensions/service'
import { livePages } from '../live-pages'
import type { McpServerManager } from '../mcp/manager'
import { onPluginState } from '../plugins/plugin-state'
import { compatibilityReport } from './plugins/compatibility'

/** `folder`: the one the host works in. Answers the way to stop following the changes. */
export function registerExtensionsIPC(connectors: McpServerManager, folder: () => string | null): () => void {
  const extensions = new Extensions({
    folder, connectors, report: compatibilityReport,
    announce: (version) => { for (const page of livePages()) emitPageEvent(page, 'extensions:changed', version) },
  })
  ipcMain.handle('extensions:list', (_event: IpcMainInvokeEvent, ask?: ExtensionAsk) => extensions.list(ask))
  ipcMain.handle('extensions:check', (_event: IpcMainInvokeEvent, ask?: ExtensionAsk & { id?: string }) => extensions.check(ask))
  const stops = [
    onPluginState(extensions.changed), connectors.onDidChangeServers(extensions.changed), onExtensionsTouched(extensions.changed),
  ]
  return () => { for (const stop of stops) stop() }
}
