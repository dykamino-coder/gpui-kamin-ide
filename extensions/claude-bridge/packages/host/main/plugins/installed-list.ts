// The installed plugins with what each holds and needs, as a person reads them.
import fs from 'fs'
import path from 'path'
import { setImmediate as nextTurn } from 'timers/promises'
import type { GitPlace } from '@kamin/bridge-contracts/extension-item'
import type { PluginContentCounts } from '@kamin/bridge-contracts/plugin-contents'
import { knownMarketplaces } from '../marketplace/known-store'
import { marketplaceAddress } from '../marketplace/url-auth'
import { countPluginContents } from '../ipc/plugins/content-scan'
import { installedPluginRows, pluginSwitches } from './installed'
import { findPluginManifest } from './manifest-file'
import { readMarketplace } from './marketplace-file'

export interface InstalledPluginInfo {
  name: string
  marketplace: string
  marketplaceAddress: ReturnType<typeof marketplaceAddress>
  /** Not switched off by the person. */
  enabled: boolean
  version: string
  scope: string
  installPath: string
  installedAt: string
  description: string
  /** Its files are on this computer. */
  isCached: boolean
  counts: PluginContentCounts
  /** A plugin of no marketplace that was downloaded. */
  repository?: GitPlace & { commit: string }
  dependencies: Array<{ name: string; requested: string; installed: boolean; enabled: boolean }>
}

/** The names a manifest asks for, each a string or an object with a name. */
const requestedNames = (dependencies: unknown): string[] =>
  (Array.isArray(dependencies) ? dependencies : [])
    .map((one) => (typeof one === 'string' ? one : one?.name))
    .filter((name): name is string => typeof name === 'string' && name !== '')

export async function installedPlugins(): Promise<InstalledPluginInfo[]> {
  const switches = pluginSwitches()
  const plugins = installedPluginRows()
  const ids = new Set(Object.keys(plugins))
  const names = new Set([...ids].map((id) => id.split('@')[0]!))
  // Each marketplace file is read once: it can list hundreds of plugins.
  const known = knownMarketplaces()
  const catalogues = new Map<string, any[]>()
  const declaredEntry = (marketplace: string, name: string): any => {
    if (!catalogues.has(marketplace)) {
      catalogues.set(marketplace, readMarketplace(known[marketplace]?.installLocation)?.plugins ?? [])
    }
    return catalogues.get(marketplace)?.find((p: any) => p?.name === name) ?? null
  }
  const dependencies = (wanted: string[], marketplace: string) => wanted.map((requested) => {
    const id = requested.includes('@') || !marketplace ? requested : `${requested}@${marketplace}`
    const name = requested.split('@')[0]!
    const installed = ids.has(id) || names.has(name)
    const enabled = installed && switches.get(id) !== false && (ids.has(id) || switches.get(name) !== false)
    return { name, requested, installed, enabled }
  })

  const rows: InstalledPluginInfo[] = []
  for (const [id, entries] of Object.entries(plugins)) {
    await nextTurn() // the scan reads the disk at once; chats and tool calls run between plugins
    const [name = '', marketplace = ''] = id.split('@')
    const declared = marketplace ? declaredEntry(marketplace, name) : null
    const entry = entries[0]
    const installPath = entry?.installPath || ''
    const manifest = installPath ? findPluginManifest(installPath)?.manifest as any : undefined
    let description: string = manifest?.description || ''
    let needs = manifest?.dependencies
    if (installPath && !description && declared) {
      description = declared.description || ''
      needs ||= declared.dependencies
    }
    const isCached = !!installPath && fs.existsSync(installPath)
    const market = marketplace && known[marketplace]?.installLocation
    const offered = market
      ? [['plugins'], ['plugins', 'mcp'], ['external_plugins']].map((folder) => path.join(market, ...folder, name))
      : []
    const contentDir = isCached ? installPath : offered.find((place) => fs.existsSync(place)) ?? ''
    rows.push({
      name,
      marketplace,
      marketplaceAddress: marketplaceAddress(known[marketplace]?.source),
      enabled: switches.get(id) !== false,
      version: entry?.version || 'unknown',
      scope: entry?.scope || 'user',
      installPath,
      installedAt: entry?.installedAt || '',
      description,
      isCached,
      counts: await countPluginContents(contentDir, { declared }),
      dependencies: dependencies(requestedNames(needs), marketplace),
      ...(entry?.repository ? { repository: { ...entry.repository, commit: entry.sourceRevision ?? '' } } : {}),
    })
  }
  return rows
}
