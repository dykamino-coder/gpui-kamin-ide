// What a marketplace offers, and the plugins inside a plugin that is one itself.

import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import path from 'path'
import fs from 'fs'
import { setImmediate as nextTurn } from 'timers/promises'
import { pluginIcon } from '../../catalog-icons/registry'
import { knownMarketplaces } from '../../marketplace/known-store'
import { pluginSource, presentPluginDir, shownText } from '../../plugins/source'
import { countPluginContents } from './content-scan'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { installedPluginRows, type InstalledRow } from '../../plugins/installed'
import type { MarketplacePlugin } from '@kamin/bridge-contracts/types'
import { findPluginManifest, hasPluginManifest } from '../../plugins/manifest-file'
import { readMarketplace } from '../../plugins/marketplace-file'

/** An author is a name or an object with one. */
const named = (author: unknown): string => shownText(author && typeof author === 'object' && 'name' in author ? author.name : author)

/** One plugin of a marketplace, from what the marketplace says about it and the
 *  files already here. Nothing is downloaded for a list: the official
 *  marketplace names 260 repositories. */
async function declaredPluginRow(p: any, marketplace: string, baseDir: string, owner: string, installed: Record<string, InstalledRow[]>): Promise<MarketplacePlugin> {
  const key = `${p.name}@${marketplace}`
  const installPath = installed[key]?.[0]?.installPath
  const isCached = !!installPath && fs.existsSync(installPath)
  const source = pluginSource(p, baseDir)
  const pluginDir = presentPluginDir(p, marketplace, baseDir) ?? (isCached ? installPath : '')
  const row = {
    name: p.name, marketplace,
    version: shownText(p.version),
    description: shownText(p.description),
    pluginPath: pluginDir,
    isInstalled: !!installed[key],
    ...(isCached ? { installPath } : {}),
    isCached,
    isRemoteSource: source.kind === 'git',
  }
  if (source.kind === 'unavailable') {
    return {
      ...row, author: named(p.author) || owner, keywords: [], hasCommands: false,
      counts: { commands: 0, agents: 0, skills: 0, lspServers: 0, mcpServers: 0, hooks: 0 },
      cloneFailed: true,
      cloneError: source.error,
      ...(typeof p.source === 'string' ? { declaredSourcePath: p.source } : {}),
    }
  }
  const manifest = pluginDir ? findPluginManifest(pluginDir)?.manifest : null
  let keywords: string[] = Array.isArray(manifest?.keywords) ? manifest.keywords : []
  if (!keywords.length && Array.isArray(p.keywords)) keywords = p.keywords
  if (p.category && !keywords.includes(p.category)) keywords = [p.category, ...keywords]
  const counts = await countPluginContents(pluginDir, { marketplaceRoot: baseDir, declared: p })
  // When a marketplace monorepo plugin declares its content via
  // explicit arrays (e.g. `skills: ["./skills/xlsx", ...]`),
  // prefer those counts over the directory scan — otherwise we
  // over-count (whole skills/ dir) or under-count (skills live
  // elsewhere). Matches how CLI interprets these manifests.
  if (Array.isArray(p.skills)) counts.skills = p.skills.length
  if (Array.isArray(p.commands)) counts.commands = p.commands.length
  if (Array.isArray(p.agents)) counts.agents = p.agents.length
  return {
    ...row, keywords, counts, iconKey: pluginIcon(pluginDir, manifest?.icon),
    author: named(manifest?.author) || named(p.author) || owner,
    hasCommands: !!pluginDir && fs.existsSync(path.join(pluginDir, 'commands')),
    ...(pluginDir ? {} : { isDownloaded: false }),
  }
}

export function registerBrowseHandlers(): void {
  ipcMain.handle('plugins:browse-marketplace', async (event: IpcMainInvokeEvent, marketplaceName: string) => {
    try {
      const marketplace = knownMarketplaces()[marketplaceName]
      if (!marketplace?.installLocation) return []

      const baseDir = marketplace.installLocation

      // Read once: a marketplace can list hundreds of plugins.
      const installedPluginsMap = installedPluginRows()
      const installedKeys = new Set(Object.keys(installedPluginsMap))

      const results: MarketplacePlugin[] = []

      const mktData = readMarketplace(baseDir)
      if (mktData) {
        try {
          if (mktData.plugins.length) {
            const { plugins } = mktData
            const total = plugins.length
            const progress = (done: number, current: string | null) =>
              emitPageEvent(event.sender, 'plugins:browse-progress', { marketplace: marketplaceName, done, total, current })
            for (const [index, p] of plugins.entries()) {
              // The scan reads the disk at once; chats and tool calls run between plugins.
              if (index % 16 === 0) progress(index, p.name)
              await nextTurn()
              results.push(await declaredPluginRow(p, marketplaceName, baseDir, named(mktData.owner), installedPluginsMap))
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

      async function scanPluginDir(dir: string, pluginDirName: string): Promise<void> {
        const manifest = findPluginManifest(dir)?.manifest
        const commandsDir = path.join(dir, 'commands')
        const hasCommands = fs.existsSync(commandsDir) && fs.statSync(commandsDir).isDirectory()

        if (!manifest && !hasCommands) return

        let name = pluginDirName
        let version = ''
        let description = ''
        let author = ''
        let keywords: string[] = []

        if (manifest) {
          name = shownText(manifest.name) || pluginDirName
          version = shownText(manifest.version)
          description = shownText(manifest.description)
          author = named(manifest.author)
          keywords = Array.isArray(manifest.keywords) ? manifest.keywords : []
        }

        const key = `${name}@${marketplaceName}`
        const counts = await countPluginContents(dir, { marketplaceRoot: baseDir })
        const installPath = installedPluginsMap[key]?.[0]?.installPath
        const isCached = !!installPath && fs.existsSync(installPath)
        results.push({
          name,
          version,
          description,
          author,
          marketplace: marketplaceName,
          keywords,
          pluginPath: dir,
          iconKey: pluginIcon(dir, manifest?.icon),
          isInstalled: installedKeys.has(key),
          ...(isCached ? { installPath } : {}),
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
          await scanPluginDir(entryPath, entry.name)
        } else {
          try {
            const subEntries = fs.readdirSync(entryPath, { withFileTypes: true }).filter(e => e.isDirectory())
            for (const sub of subEntries) {
              await scanPluginDir(path.join(entryPath, sub.name), sub.name)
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
      const mktData = readMarketplace(pluginPath)
      if (!mktData) return []
      const nestedName = typeof mktData.name === 'string' ? mktData.name : path.basename(pluginPath)
      const installed = installedPluginRows()
      const installedKeys = new Set(Object.keys(installed))
      const results: MarketplacePlugin[] = []
      for (const p of mktData.plugins) {
        await nextTurn()
        const name: string = p.name
        // A row without a source, or with one that is not here: `<pluginPath>/plugins/<name>`.
        const source = p.source === undefined ? undefined : pluginSource(p, pluginPath)
        let childDir = source?.kind === 'local' ? source.dir : null
        if (!childDir) {
          const guess = path.join(pluginPath, 'plugins', name)
          if (fs.existsSync(guess)) childDir = guess
        }
        const key = `${name}@${nestedName}`
        const counts = childDir ? await countPluginContents(childDir, { marketplaceRoot: pluginPath, declared: p }) : { commands: 0, agents: 0, skills: 0, lspServers: 0, mcpServers: 0, hooks: 0 }
        let isCached = false
        if (installedKeys.has(key)) {
          const ie = installed[key]?.[0]
          if (ie?.installPath && fs.existsSync(ie.installPath)) isCached = true
        }
        results.push({
          name,
          version: shownText(p.version),
          description: shownText(p.description),
          author: named(p.author) || named(mktData.owner),
          marketplace: nestedName,
          keywords: Array.isArray(p.keywords) ? p.keywords : [],
          pluginPath: childDir || '',
          iconKey: childDir ? pluginIcon(childDir, findPluginManifest(childDir)?.manifest.icon) : undefined,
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
