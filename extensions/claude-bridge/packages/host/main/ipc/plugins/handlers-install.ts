// IPC handlers: install / uninstall / install-from-local-folder.
import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { recognize } from '../../extensions/received-folder'
import { installFolder, installListed, switchPlugin, toldInstalled, toldUninstalled, uninstallPlugin } from '../../plugins/operations'
import { errorText } from '@kamin/bridge-contracts/error-text'

export function registerInstallHandlers(reloadMcp: () => Promise<void>): void {
  ipcMain.handle('plugins:install', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string, pluginPath: string) => {
    const installed = await installListed(pluginName, marketplace, pluginPath)
    // Pick up plugin-declared MCP servers immediately without restart.
    await reloadMcp()
    await toldInstalled(installed)
  })

  ipcMain.handle('plugins:install-local', async () => {
    const { dialog } = await import('@kaminide/host-compat')
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select plugin folder',
    })
    if (result.canceled || result.filePaths.length === 0) return null

    const { kind, root } = await recognize(result.filePaths[0]!)
    if (kind !== 'plugin') throw new Error('This folder is a skill, not a plugin.')
    const { pluginName, version, cacheDir } = await installFolder({ source: root })
    await reloadMcp()

    return { name: pluginName, marketplace: 'local', version, installPath: cacheDir }
  })

  ipcMain.handle('plugins:uninstall', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string) => {
    const id = `${pluginName}@${marketplace}`
    await uninstallPlugin(id)
    // Drop plugin-sourced MCP entries immediately after uninstall.
    await reloadMcp()
    await toldUninstalled(id)
  })

  ipcMain.handle('plugins:set-enabled', async (_event: IpcMainInvokeEvent, pluginId: string, enabled: boolean) => {
    if (typeof pluginId !== 'string' || !pluginId.includes('@') || typeof enabled !== 'boolean') {
      return { ok: false, error: 'Invalid plugin id or enabled state' }
    }
    try {
      await switchPlugin(pluginId, enabled)
    } catch (error) {
      return { ok: false, error: errorText(error) }
    }
    await reloadMcp()
    return { ok: true, restartRequired: true }
  })
}
