// IPC handlers: marketplace plugin browsing (top-level + nested).
// Extracted from `electron/main/ipc/plugins.ts` (Sprint 2 / Stage C, C2).

import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { setImmediate as nextTurn } from 'timers/promises'
import { marketplaceEntries, pluginSource, presentPluginDir } from '../../plugins/source'
import { countPluginContents } from './content-scan'
import { readPluginJson } from '../../plugins/json-file'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { installedPluginRows } from '../../plugins/installed'
import { findPluginManifest, findMarketplaceFile, hasPluginManifest } from '../../plugins/manifest-file'

/** One plugin of a marketplace, from what the marketplace says about it and the
 *  files already here. Nothing is downloaded for a list: the official
 *  marketplace names 260 repositories. */
function declaredPluginRow(p: any, marketplace: string, baseDir: string, owner: string | undefined, installed: Record<string, any[]>) {
  const key = `${p.name}@${marketplace}`
  const installPath = installed[key]?.[0]?.installPath
  const isCached = !!installPath && fs.existsSync(installPath)
  const source = pluginSource(p, baseDir)
  const pluginDir = presentPluginDir(p, baseDir) ?? (isCached ? installPath : '')
  const named = (author: any): string => author?.name || (typeof author === 'string' ? author : '')
  const row = {
    name: p.name, marketplace,
    version: p.version || '',
    description: p.description || '',
    pluginPath: pluginDir,
    isInstalled: !!installed[key],
    isCached,
    isRemoteSource: source.kind === 'git',
  }
  if (source.kind === 'unavailable') {
    return {
      ...row, author: named(p.author) || owner || '', keywords: [], hasCommands: false,
      counts: { commands: 0, agents: 0, skills: 0, lspServers: 0, mcpServers: 0, hooks: 0 },
      cloneFailed: true,
      cloneError: source.error,
      ...(typeof p.source === 'string' ? { declaredSourcePath: p.source } : {}),
    }
  }
  const manifest = pluginDir ? readPluginJson(findPluginManifest(pluginDir)?.file) : null
  let keywords: string[] = Array.isArray(manifest?.keywords) ? manifest.keywords : []
  if (!keywords.length && Array.isArray(p.keywords)) keywords = p.keywords
  if (p.category && !keywords.includes(p.category)) keywords = [p.category, ...keywords]
  const counts = countPluginContents(pluginDir, { marketplaceRoot: baseDir, declared: p })
  // When a marketplace monorepo plugin declares its content via
  // explicit arrays (e.g. `skills: ["./skills/xlsx", ...]`),
  // prefer those counts over the directory scan — otherwise we
  // over-count (whole skills/ dir) or under-count (skills live
  // elsewhere). Matches how CLI interprets these manifests.
  if (Array.isArray(p.skills)) counts.skills = p.skills.length
  if (Array.isArray(p.commands)) counts.commands = p.commands.length
  if (Array.isArray(p.agents)) counts.agents = p.agents.length
  return {
    ...row, keywords, counts,
    author: named(manifest?.author) || named(p.author) || owner || '',
    hasCommands: !!pluginDir && fs.existsSync(path.join(pluginDir, 'commands')),
    ...(pluginDir ? {} : { isDownloaded: false }),
  }
}

export function registerBrowseHandlers(): void {
  ipcMain.handle('plugins:browse-marketplace', async (event: IpcMainInvokeEvent, marketplaceName: string) => {
    const knownFile = path.join(os.homedir(), '.claude', 'plugins', 'known_marketplaces.json')
    try {
      const marketplace = readPluginJson(knownFile)?.[marketplaceName]
      if (!marketplace?.installLocation) return []

      const baseDir = marketplace.installLocation

      // Read once: a marketplace can list hundreds of plugins.
      const installedPluginsMap = installedPluginRows()
      const installedKeys = new Set(Object.keys(installedPluginsMap))

      const results: any[] = []

      const mktData = readPluginJson(findMarketplaceFile(baseDir))
      if (mktData) {
        try {
          if (Array.isArray(mktData.plugins)) {
            const plugins = marketplaceEntries(mktData)
            const total = plugins.length
            const progress = (done: number, current: string | null) =>
              emitPageEvent(event.sender, 'plugins:browse-progress', { marketplace: marketplaceName, done, total, current })
            for (const [index, p] of plugins.entries()) {
              // The scan reads the disk at once; chats and tool calls run between plugins.
              if (index % 16 === 0) progress(index, p.name)
              await nextTurn()
              results.push(declaredPluginRow(p, marketplaceName, baseDir, mktData.owner?.name, installedPluginsMap))
            }
            progress(total, null)
            return results
          }
        } catch (error) {
          console.warn(`[plugins] the plugins ${marketplaceName} declares were not read: ${(error as Error).message}`)
        }
      }

      let scanDir: string
      if (marketplaceName === 'anthropic-agent-skills') {
        scanDir = path.join(baseDir, 'skills')
      } else {
        scanDir = path.join(baseDir, 'plugins')
      }
      if (!fs.existsSync(scanDir)) return results

      function scanPluginDir(dir: string, pluginDirName: string) {
        const manifestPath = findPluginManifest(dir)?.file ?? ''
        const commandsDir = path.join(dir, 'commands')
        const hasManifest = fs.existsSync(manifestPath)
        const hasCommands = fs.existsSync(commandsDir) && fs.statSync(commandsDir).isDirectory()

        if (!hasManifest && !hasCommands) return

        let name = pluginDirName
        let version = ''
        let description = ''
        let author = ''
        let keywords: string[] = []

        if (hasManifest) {
          const manifest = readPluginJson(manifestPath)
          if (manifest) {
            name = manifest.name || pluginDirName
            version = manifest.version || ''
            description = manifest.description || ''
            author = manifest.author?.name || (typeof manifest.author === 'string' ? manifest.author : '')
            keywords = Array.isArray(manifest.keywords) ? manifest.keywords : []
          }
        }

        const key = `${name}@${marketplaceName}`
        const counts = countPluginContents(dir, { marketplaceRoot: baseDir })
        let isCached = false
        if (installedKeys.has(key)) {
          const ie = installedPluginsMap[key]?.[0]
          if (ie?.installPath && fs.existsSync(ie.installPath)) isCached = true
        }
        results.push({
          name,
          version,
          description,
          author,
          marketplace: marketplaceName,
          keywords,
          pluginPath: dir,
          isInstalled: installedKeys.has(key),
          isCached,
          hasCommands,
          counts,
        })
      }

      const entries = fs.readdirSync(scanDir, { withFileTypes: true }).filter(e => e.isDirectory())
      for (const entry of entries) {
        await nextTurn()
        const entryPath = path.join(scanDir, entry.name)
        const hasManifest = hasPluginManifest(entryPath)
        const hasCommands = fs.existsSync(path.join(entryPath, 'commands'))

        if (hasManifest || hasCommands) {
          scanPluginDir(entryPath, entry.name)
        } else {
          try {
            const subEntries = fs.readdirSync(entryPath, { withFileTypes: true }).filter(e => e.isDirectory())
            for (const sub of subEntries) {
              scanPluginDir(path.join(entryPath, sub.name), sub.name)
            }
          } catch (error) {
            console.warn(`[plugins] ${entryPath} was not read: ${(error as Error).message}`)
          }
        }
      }

      return results
    } catch (error) {
      console.warn(`[plugins] the marketplace ${marketplaceName} was not read: ${(error as Error).message}`)
      return []
    }
  })

  // Browse plugins DECLARED in a nested marketplace.json (the "broken
  // marketplace" case — a plugin whose installed directory actually carries
  // `.claude-plugin/marketplace.json` instead of `plugin.json`). Returns
  // one row per child plugin with the install status resolved against the
  // user's global `installed_plugins.json`. No git clones — declared plugin
  // sources need to be resolvable relative to the parent dir.
  ipcMain.handle('plugins:browse-nested-marketplace', async (_event: IpcMainInvokeEvent, pluginPath: string) => {
    try {
      if (!pluginPath || !fs.existsSync(pluginPath)) return []
      const mktData = readPluginJson(findMarketplaceFile(pluginPath))
      if (!mktData) return []
      const nestedName: string = typeof mktData?.name === 'string' ? mktData.name : path.basename(pluginPath)
      const plugins: any[] = Array.isArray(mktData?.plugins) ? mktData.plugins : []
      const installed = installedPluginRows()
      const installedKeys = new Set(Object.keys(installed))
      const results: any[] = []
      for (const p of plugins) {
        await nextTurn()
        const name: string = p.name || 'unknown'
        // Resolve child directory. Supports the shapes we've observed in
        // the wild: `source: "./plugins/foo"` (relative dir), `source:
        // {source:'directory',path:'./foo'}`, or no source at all → look
        // for `<pluginPath>/plugins/<name>` as a fallback.
        let childDir: string | null = null
        const src = p.source
        if (typeof src === 'string') childDir = path.isAbsolute(src) ? src : path.join(pluginPath, src)
        else if (src && typeof src === 'object' && src.source === 'directory' && typeof src.path === 'string') {
          childDir = path.isAbsolute(src.path) ? src.path : path.join(pluginPath, src.path)
        }
        if (!childDir || !fs.existsSync(childDir)) {
          const guess = path.join(pluginPath, 'plugins', name)
          if (fs.existsSync(guess)) childDir = guess
        }
        const key = `${name}@${nestedName}`
        const counts = childDir ? countPluginContents(childDir, { marketplaceRoot: pluginPath, declared: p }) : { commands: 0, agents: 0, skills: 0, lspServers: 0, mcpServers: 0, hooks: 0 }
        let isCached = false
        if (installedKeys.has(key)) {
          const ie = installed[key]?.[0]
          if (ie?.installPath && fs.existsSync(ie.installPath)) isCached = true
        }
        results.push({
          name,
          version: p.version || '',
          description: p.description || '',
          author: p.author?.name || (typeof p.author === 'string' ? p.author : '') || mktData.owner?.name || '',
          marketplace: nestedName,
          keywords: Array.isArray(p.keywords) ? p.keywords : [],
          pluginPath: childDir || '',
          isInstalled: installedKeys.has(key),
          isCached,
          hasCommands: !!childDir && fs.existsSync(path.join(childDir, 'commands')),
          counts,
        })
      }
      return results
    } catch (error) {
      console.warn(`[plugins] the marketplace in ${pluginPath} was not read: ${(error as Error).message}`)
      return []
    }
  })
}
