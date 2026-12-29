import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { ExtensionAsk, ExtensionInstallOptions, ExtensionSource } from '@kamin/bridge-contracts/extension-item'
import type { FolderRequest } from '@kamin/bridge-contracts/folder-transfer'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { onExtensionsTouched } from '../extensions/changes'
import { offerExtensions, type HostExtensions } from '../extensions/host-extensions'
import { ExtensionOperations } from '../extensions/operations'
import { ReceivedFolders } from '../extensions/received-folder'
import { Extensions } from '../extensions/service'
import { livePages } from '../live-pages'
import type { McpServerManager } from '../mcp/manager'
import { onPluginState } from '../plugins/plugin-state'
import { forceSync, type ForceSyncContext } from '../sync/force-sync'
import { compatibilityReport } from './plugins/compatibility'
import { invalidateSkillsCache } from './skills-agents'

export interface ExtensionsContext extends ForceSyncContext {
  connectors: McpServerManager
  /** The one the host works in. */
  folder: () => string | null
  restartPlugins: () => Promise<void>
  engineOf: HostExtensions['engineOf']
}

/** Answers the way to stop following the changes. */
export function registerExtensionsIPC(context: ExtensionsContext): () => void {
  const { connectors, folder } = context
  const extensions = new Extensions({
    folder, connectors, report: compatibilityReport,
    announce: (version) => { for (const page of livePages()) emitPageEvent(page, 'extensions:changed', version) },
  })
  ipcMain.handle('extensions:list', (_event: IpcMainInvokeEvent, ask?: ExtensionAsk) => extensions.list(ask))
  ipcMain.handle('extensions:check', (_event: IpcMainInvokeEvent, ask?: ExtensionAsk & { id?: string }) => extensions.check(ask))
  const received = new ReceivedFolders()
  ipcMain.handle('extensions:folder', (_event: IpcMainInvokeEvent, request: FolderRequest) => received.request(request))
  const operations = new ExtensionOperations({
    extensions, received, folder, connectors, restartPlugins: context.restartPlugins,
    connected: () => {
      const { serverUrl, token } = context.configStore.get() ?? {}
      return !!serverUrl && !!token
    },
    sync: () => forceSync(context),
  })
  const arriving = ({ sender }: IpcMainInvokeEvent, of: string) => (percent: number) => emitPageEvent(sender, 'extensions:progress', { of, percent })
  ipcMain.handle('extensions:install', (event: IpcMainInvokeEvent, source: ExtensionSource, options?: ExtensionInstallOptions) =>
    operations.install(source, options, 'git' in source ? arriving(event, source.git) : undefined))
  ipcMain.handle('extensions:update', (event: IpcMainInvokeEvent, id: string) => operations.update(id, arriving(event, id)))
  ipcMain.handle('extensions:enable', (_event: IpcMainInvokeEvent, id: string) => operations.enable(id))
  ipcMain.handle('extensions:disable', (_event: IpcMainInvokeEvent, id: string) => operations.disable(id))
  ipcMain.handle('extensions:remove', (_event: IpcMainInvokeEvent, id: string) => operations.remove(id))
  const stops = [
    onPluginState(extensions.changed), connectors.onDidChangeServers(extensions.connectorsChanged), onExtensionsTouched(extensions.changed),
    onExtensionsTouched(invalidateSkillsCache), offerExtensions({ extensions, operations, engineOf: context.engineOf }),
  ]
  return () => { for (const stop of stops) stop() }
}
