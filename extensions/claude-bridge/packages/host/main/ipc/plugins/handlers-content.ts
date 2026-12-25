// IPC handlers: plugin content discovery (preview + installed list).
// Extracted from `electron/main/ipc/plugins.ts` (Sprint 2 / Stage C, C2).

import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import path from 'path'
import fs from 'fs'
import { setImmediate as nextTurn } from 'timers/promises'
import { knownMarketplaces } from '../../marketplace/known-store'
import { marketplaceAddress } from '../../marketplace/url-auth'
import { countPluginContents, listPluginContents } from './content-scan'
import { installedPluginRows, pluginSwitches } from '../../plugins/installed'
import { findPluginManifest, findMarketplaceFile } from '../../plugins/manifest-file'
import { readPluginJson } from '../../plugins/json-file'

export function registerContentHandlers(): void {
  ipcMain.handle('plugins:get-contents', (_event: IpcMainInvokeEvent, pluginDir: string) => {
    if (typeof pluginDir !== 'string' || !pluginDir) return null
    return listPluginContents(pluginDir)
  })

  ipcMain.handle('plugins:list-installed', async () => {
    const enabledMap = pluginSwitches()
    try {
      const plugins = installedPluginRows()
      const installedKeys = new Set(Object.keys(plugins))
      const installedBareNames = new Set([...installedKeys].map(k => k.split('@')[0]!))
      // Each marketplace file is read once: it can list hundreds of plugins.
      const known = knownMarketplaces()
      const catalogues = new Map<string, any[]>()
      const declaredEntry = (marketplace: string, name: string): any => {
        if (!catalogues.has(marketplace)) {
          const root = known[marketplace]?.installLocation
          const mkt = root ? readPluginJson(findMarketplaceFile(root)) : null
          catalogues.set(marketplace, Array.isArray(mkt?.plugins) ? mkt.plugins : [])
        }
        return catalogues.get(marketplace)?.find((p: any) => p?.name === name) ?? null
      }
      const rows: any[] = []
      for (const [key, entries] of Object.entries(plugins)) {
        await nextTurn() // the scan reads the disk at once; chats and tool calls run between plugins
        const [name = '', marketplace] = key.split('@')
        const declared = marketplace ? declaredEntry(marketplace, name) : null
        const entry = entries[0]
        let description = ''
        let rawDeps: unknown = null
        if (entry?.installPath) {
          const manifest = readPluginJson(findPluginManifest(entry.installPath)?.file)
          description = manifest?.description || ''
          rawDeps = manifest?.dependencies
          if (!description && declared) {
            description = declared.description || ''
            if (!rawDeps) rawDeps = declared.dependencies
          }
        }
        const installPath = entry?.installPath || ''
        const isCached = installPath ? fs.existsSync(installPath) : false
        let contentDir = isCached ? installPath : ''
        const mktRoot = marketplace && known[marketplace]?.installLocation
        if (!contentDir && mktRoot) {
          for (const candidate of [
            path.join(mktRoot, 'plugins', name),
            path.join(mktRoot, 'plugins', 'mcp', name),
            path.join(mktRoot, 'external_plugins', name),
          ]) {
            if (fs.existsSync(candidate)) { contentDir = candidate; break }
          }
        }
        const counts = countPluginContents(contentDir, { declared })

        const depList: Array<{ name: string; requested: string; installed: boolean; enabled: boolean }> = []
        if (Array.isArray(rawDeps)) {
          for (const rawDep of rawDeps) {
            const depRaw = typeof rawDep === 'string' ? rawDep
              : (rawDep && typeof rawDep === 'object' && typeof (rawDep as any).name === 'string')
                ? String((rawDep as any).name) : null
            if (!depRaw) continue
            const qualifiedForm = depRaw.includes('@')
              ? depRaw
              : (marketplace ? `${depRaw}@${marketplace}` : depRaw)
            const bareForm = depRaw.split('@')[0]!
            const installed = installedKeys.has(qualifiedForm) || installedBareNames.has(bareForm)
            const enabled = installed
              && enabledMap.get(qualifiedForm) !== false
              && (!installedKeys.has(qualifiedForm) ? enabledMap.get(bareForm) !== false : true)
            depList.push({ name: bareForm, requested: depRaw, installed, enabled })
          }
        }

        rows.push({
          name,
          marketplace: marketplace || '',
          marketplaceAddress: marketplaceAddress(known[marketplace ?? '']?.source),
          enabled: enabledMap.get(key) !== false,
          version: entry?.version || 'unknown',
          scope: entry?.scope || 'user',
          installPath,
          installedAt: entry?.installedAt || '',
          description,
          isCached,
          counts,
          dependencies: depList,
        })
      }
      return rows
    } catch { return [] }
  })
}
