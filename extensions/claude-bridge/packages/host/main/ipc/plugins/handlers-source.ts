// IPC handlers: where the files of a plugin are, and their download.

import fs from 'fs'
import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { installedPluginDir } from '../../plugins/installed'
import { pluginIcon } from '../../catalog-icons/registry'
import { findPluginManifest } from '../../plugins/manifest-file'
import { PluginCatalog } from '../../plugins/catalog'
import { declaredFiles } from '../../plugins/declared-files'
import { artworkBase, pluginSource, resolvePluginSource } from '../../plugins/source'
import { errorText } from '@kamin/bridge-contracts/error-text'

export function registerSourceHandlers(): void {
  ipcMain.handle('plugins:get-source-path', async (_event: IpcMainInvokeEvent, name: string, marketplace: string) =>
    declaredFiles(name, marketplace, { download: false }).then(files => files.source, error => {
      const copy = installedPluginDir(`${name}@${marketplace}`)
      if (copy && fs.existsSync(copy)) return copy
      throw error
    }))

  // Download the declared source (a preview before the install, or once more after a failure).
  ipcMain.handle('plugins:retry-plugin-source', async (_event: IpcMainInvokeEvent, pluginName: string, marketplace: string) => {
    try {
      const catalog = new PluginCatalog()
      const base = catalog.root(marketplace)
      if (!base) return { ok: false, error: 'Marketplace not found' }
      const plugin = catalog.listed(pluginName, marketplace)
      if (!plugin) return { ok: false, error: 'Plugin no longer listed' }
      const result = await resolvePluginSource(plugin, marketplace, base)
      if (result.dir) {
        const boundary = artworkBase(pluginSource(plugin, base), base, result.dir)
        await pluginIcon(result.dir, findPluginManifest(result.dir)?.manifest.icon, boundary)
      }
      return result.dir ? { ok: true } : { ok: false, error: result.error ?? 'Source unavailable' }
    } catch (error) {
      return { ok: false, error: errorText(error) }
    }
  })
}
