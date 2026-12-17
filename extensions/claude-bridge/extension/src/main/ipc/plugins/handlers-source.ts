// IPC handlers: plugin source path resolution + cache sync + sub-clone pull.
// Extracted from `electron/main/ipc/plugins.ts` (Sprint 2 / Stage C, C2).

import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import path from 'path'
import fs from 'fs'
import { PluginCatalog } from '@kamin/bridge-host/main/plugins/catalog'
import { readKnownMarketplaces } from '@kamin/bridge-host/main/marketplace/known-store'
import { resolvePluginSource } from '@kamin/bridge-host/main/plugins/source'
import { pullSubClone, syncPluginCacheFromSubClone } from '../../plugins/sub-clone'
import { installPluginCache, reviewPublication } from './handlers-install'

async function pluginSource(pluginName: string, marketplace: string) {
  const catalog = new PluginCatalog()
  const root = catalog.root(marketplace)
  if (!root) throw new Error('Marketplace not found')
  const entry = catalog.entry(pluginName, marketplace)
  // A failed declared source must never fall back to copying a different
  // folder over the last working plugin.
  if (entry?.source) {
    const result = await resolvePluginSource(entry, marketplace, root)
    if (!result.dir) throw new Error(result.error ?? 'Plugin source unavailable')
    return result.dir
  }
  const child = path.join(root, pluginName)
  return fs.existsSync(child) ? child : root
}

export function registerSourceHandlers(reloadMcp: () => Promise<void>): void {
  ipcMain.handle('plugins:get-source-path', async (_event: IpcMainInvokeEvent, name: string, marketplace: string) =>
    pluginSource(name, marketplace).catch(() => null))

  ipcMain.handle('plugins:sync-cache', async (_event: IpcMainInvokeEvent, name: string, marketplace: string) => {
    const source = await pluginSource(name, marketplace)
    const { version, cacheDir } = await installPluginCache({ name, marketplace, source, preserveEnabled: true })
    await reloadMcp()
    return { version, cacheDir }
  })

  // Resolve the declared source again. A failed clone never owns the final directory.
  ipcMain.handle('plugins:retry-plugin-source', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string) => {
    try {
      const catalog = new PluginCatalog()
      const base = catalog.root(marketplace)
      if (!base) return { ok: false, error: 'Marketplace not found' }
      const plugin = catalog.entry(pluginName, marketplace)
      if (!plugin) return { ok: false, error: 'Plugin no longer listed' }
      const result = await resolvePluginSource(plugin, marketplace, base)
      return result.dir ? { ok: true } : { ok: false, error: result.error ?? 'Source unavailable' }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // Pull a git-sourced plugin's sub-clone and refresh its installed cache.
  // UI "Update" button on the plugin card invokes this. Returns:
  //   { ok, changed?, version?, error? }
  ipcMain.handle('plugins:refresh-plugin-source', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string) => {
    let baseDir: string | undefined
    try { baseDir = readKnownMarketplaces()[marketplace]?.installLocation }
    catch { return { ok: false, error: 'known_marketplaces.json malformed' } }
    if (!baseDir) return { ok: false, error: 'Marketplace not found' }
    const pullResult = await pullSubClone(baseDir, pluginName)
    if (!pullResult.ok) {
      return { ok: false, error: pullResult.error || 'git pull failed' }
    }
    if (pullResult.skipped) {
      return { ok: true, changed: false, skipped: pullResult.skipped, note: 'Plugin source is not a git checkout — nothing to pull' }
    }
    const sync = await syncPluginCacheFromSubClone(pluginName, marketplace, baseDir, pullResult.revision)
    if (!sync.ok) return { ok: false, changed: pullResult.changed, error: 'Cache sync failed: ' + sync.error }
    if (sync.publication) {
      await reviewPublication(sync.publication)
      await reloadMcp()
    }
    return { ok: true, changed: !!(pullResult.changed || sync.changed), version: sync.version }
  })
}
