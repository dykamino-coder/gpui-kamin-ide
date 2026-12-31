// IPC handlers: plugin content discovery (preview + installed list).
import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { requirePluginList } from '../../plugins/installed'
import { installedPlugins } from '../../plugins/installed-list'
import { catalogIcon } from '../../catalog-icons/registry'
import { listPluginContents } from './content-list'

export function registerContentHandlers(): void {
  ipcMain.handle('plugins:catalog-icon', (_event: IpcMainInvokeEvent, key: string) => catalogIcon(key))
  ipcMain.handle('plugins:get-contents', (_event: IpcMainInvokeEvent, pluginDir: string) => {
    if (typeof pluginDir !== 'string' || !pluginDir) return null
    return listPluginContents(pluginDir)
  })

  ipcMain.handle('plugins:list-installed', () => requirePluginList().then(installedPlugins))
}
