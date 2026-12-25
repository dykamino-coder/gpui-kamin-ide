// IPC handlers: install / uninstall / install-from-local-folder.
// Extracted from `electron/main/ipc/plugins.ts` (Sprint 2 / Stage C, C2).

import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { publishPlugin, type PluginInstall, type PluginPublication } from '../../plugins/publish'
import { enabledDependants, assertCanEnablePlugins, resolveDependencyClosure } from '../../plugins/dependencies'
import { requestHookApproval } from '../../sync/hook-approvals'
import { filesToInstall } from '../../plugins/declared-files'
import { changePlugins, type PluginRegistry } from '../../plugins/registry'

async function requestDependencyHookApprovals(data: PluginRegistry, dependencyIds: readonly string[]): Promise<void> {
  for (const dependencyId of dependencyIds) {
    const root = data?.plugins?.[dependencyId]?.[0]?.installPath
    if (typeof root === 'string') {
      try { await requestHookApproval(dependencyId, root, data.catalog) } catch { /* approval remains discoverable from the modal scan */ }
    }
  }
}

export async function reviewPublication(result: PluginPublication): Promise<void> {
  const { data, dependencies, cacheDir, key } = result
  try { await requestHookApproval(key, cacheDir, data.catalog) } catch { /* retried by the pending approval scan */ }
  await requestDependencyHookApprovals(data, dependencies)
}

export async function installPluginCache(input: Omit<PluginInstall, 'update'>) {
  const result = await publishPlugin(input)
  if (!result) throw new Error('Plugin installation did not publish a cache')
  await reviewPublication(result)
  return result
}

export function registerInstallHandlers(reloadMcp: () => Promise<void>): void {
  ipcMain.handle('plugins:install', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string, pluginPath: string) => {
    const { key, cacheDir, version } = await installPluginCache({ name: pluginName, marketplace, ...await filesToInstall(pluginName, marketplace, pluginPath) })
    // Pick up plugin-declared MCP servers immediately without restart.
    await reloadMcp()
    // Fire bridge-emit event so user-registered hooks can react to the install.
    try {
      const { emitBridgeHookEvent } = await import('../../hooks/emit-bridge-event')
      emitBridgeHookEvent('PluginInstalled', { pluginId: key, version, installPath: cacheDir })
    } catch { /* ignore */ }
  })

  ipcMain.handle('plugins:install-local', async () => {
    const { dialog } = await import('@kaminide/host-compat')
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select plugin folder',
    })
    if (result.canceled || result.filePaths.length === 0) return null

    const marketplace = 'local'
    const { pluginName, version, cacheDir } = await installPluginCache({ marketplace, source: result.filePaths[0] })
    await reloadMcp()

    return { name: pluginName, marketplace, version, installPath: cacheDir }
  })

  ipcMain.handle('plugins:uninstall', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string) => {
    await changePlugins(async data => {
      const key = pluginName + '@' + marketplace
      const dependants = enabledDependants(data, key)
      if (dependants.length) throw new Error('Cannot uninstall ' + key + '; required by enabled plugin(s): ' + dependants.join(', '))
      await data.uninstall(pluginName, marketplace)
    })
    // Drop plugin-sourced MCP entries immediately after uninstall.
    await reloadMcp()
    try {
      const { emitBridgeHookEvent } = await import('../../hooks/emit-bridge-event')
      emitBridgeHookEvent('PluginUninstalled', { pluginId: `${pluginName}@${marketplace}` })
    } catch { /* ignore */ }
  })

  ipcMain.handle('plugins:set-enabled', async (_event: IpcMainInvokeEvent, pluginId: string, enabled: boolean) => {
    if (typeof pluginId !== 'string' || !pluginId.includes('@') || typeof enabled !== 'boolean') {
      return { ok: false, error: 'Invalid plugin id or enabled state' }
    }
    const result = await changePlugins(async data => {
      if (!data.plugins[pluginId]) return { error: 'Plugin ' + pluginId + ' is not installed' }
      const dependencies = enabled ? resolveDependencyClosure(data, pluginId) : []
      if (enabled) {
        try {
          await assertCanEnablePlugins(data, [...dependencies, pluginId])
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) }
        }
      } else {
        const dependants = enabledDependants(data, pluginId)
        if (dependants.length) return { error: 'Required by enabled plugin(s): ' + dependants.join(', ') }
      }
      data.commit({ dependencies, key: pluginId, enabled })
      return { data, dependencies }
    })
    if (!result.data) return { ok: false, error: result.error }
    if (enabled) {
      await requestDependencyHookApprovals(result.data, result.dependencies)
      const root = result.data.plugins[pluginId]?.[0]?.installPath
      if (typeof root === 'string') await requestHookApproval(pluginId, root, result.data.catalog)
    }
    await reloadMcp()
    return { ok: true, restartRequired: true }
  })
}
