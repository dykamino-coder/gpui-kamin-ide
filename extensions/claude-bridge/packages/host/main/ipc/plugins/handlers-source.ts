// IPC handlers: plugin source path resolution + cache sync + sub-clone pull.
// Extracted from `electron/main/ipc/plugins.ts` (Sprint 2 / Stage C, C2).

import fs from 'fs'
import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { installedPluginDir } from '../../plugins/installed'
import { PluginCatalog } from '../../plugins/catalog'
import { knownMarketplaces } from '../../marketplace/known-store'
import { declaredFiles } from '../../plugins/declared-files'
import { resolvePluginSource } from '../../plugins/source'
import { updatePluginSource, syncPluginCacheFromSubClone } from '../../plugins/sub-clone'
import { installPluginCache, reviewPublication } from '../../plugins/operations'

export function registerSourceHandlers(reloadMcp: () => Promise<void>): void {
  ipcMain.handle('plugins:get-source-path', async (_event: IpcMainInvokeEvent, name: string, marketplace: string) =>
    declaredFiles(name, marketplace, { download: false }).then(files => files.source, error => {
      const copy = installedPluginDir(`${name}@${marketplace}`)
      if (copy && fs.existsSync(copy)) return copy
      throw error
    }))

  ipcMain.handle('plugins:sync-cache', async (_event: IpcMainInvokeEvent, name: string, marketplace: string) => {
    const files = await declaredFiles(name, marketplace)
    const { version, cacheDir } = await installPluginCache({ name, marketplace, ...files, preserveEnabled: true })
    await reloadMcp()
    return { version, cacheDir }
  })

  // Download the declared source (a preview before the install, or once more after a failure).
  ipcMain.handle('plugins:retry-plugin-source', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string) => {
    try {
      const catalog = new PluginCatalog()
      const base = catalog.root(marketplace)
      if (!base) return { ok: false, error: 'Marketplace not found' }
      const plugin = catalog.listed(pluginName, marketplace)
      if (!plugin) return { ok: false, error: 'Plugin no longer listed' }
      const result = await resolvePluginSource(plugin, marketplace, base)
      return result.dir ? { ok: true } : { ok: false, error: result.error ?? 'Source unavailable' }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // Update a git-sourced plugin's files and refresh its installed cache.
  // UI "Update" button on the plugin card invokes this. Returns:
  //   { ok, changed?, version?, error? }
  ipcMain.handle('plugins:refresh-plugin-source', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string) => {
    const baseDir = knownMarketplaces()[marketplace]?.installLocation
    if (!baseDir) return { ok: false, error: 'Marketplace not found' }
    const update = await updatePluginSource(baseDir, marketplace, pluginName)
    if (!update.ok) return { ok: false, error: update.error || 'Download failed' }
    if (update.skipped) {
      return { ok: true, changed: false, skipped: update.skipped, note: 'The plugin does not come from a Git repository of its own' }
    }
    const sync = await syncPluginCacheFromSubClone(pluginName, marketplace, baseDir, update.revision, update.dir)
    if (!sync.ok) return { ok: false, changed: false, error: 'Cache sync failed: ' + sync.error }
    if (sync.publication) {
      await reviewPublication(sync.publication)
      await reloadMcp()
    }
    return { ok: true, changed: sync.changed, version: sync.version }
  })
}
