// The installed plugins with what each holds and needs, as a person reads them.
import fs from 'fs'
import path from 'path'
import { catalogRows } from '../ipc/catalog-read'
import type { InstalledPluginInfo } from '@kamin/bridge-contracts/plugin-contents'
import { pluginIcon } from '../catalog-icons/registry'
import { marketplaceAddress } from '../marketplace/url-auth'
import { countPluginContents } from '../ipc/plugins/content-scan'
import { PluginCards } from './card-state'
import { splitPluginId } from './plugin-id'
import { shownText } from './source'

export async function installedPlugins(): Promise<InstalledPluginInfo[]> {
  const cards = new PluginCards()
  const { known, installed: plugins } = cards
  const rows = await catalogRows(Object.entries(plugins), async ([id, entries]): Promise<InstalledPluginInfo | null> => {
    const { name, marketplace } = splitPluginId(id)
    const declared = cards.entry(name, marketplace)
    const entry = entries[0]
    const installPath = entry?.installPath || ''
    const manifest = await cards.manifest(id)
    const description = shownText(manifest.description) || shownText(declared?.description)
    const state = await cards.state(id)
    if (!state.isInstalled) return null
    const { isCached, enabled, dependencies, hasOptions } = state
    const market = marketplace && known[marketplace]?.installLocation
    const offered = market
      ? [['plugins'], ['plugins', 'mcp'], ['external_plugins']].map((folder) => path.join(market, ...folder, name))
      : []
    const contentDir = isCached ? installPath : offered.find((place) => fs.existsSync(place)) ?? ''
    const manifests = contentDir ? await cards.filesAt(contentDir) : undefined
    const counts = await countPluginContents(contentDir, { declared, installed: plugins, manifests })
    if (counts.nestedMarketplaceName && known[counts.nestedMarketplaceName]?.installLocation) {
      counts.nestedMarketplaceRegistered = true
    }
    return {
      name,
      marketplace,
      iconKey: await pluginIcon(contentDir, manifest.icon, isCached ? installPath : market || ''),
      marketplaceAddress: marketplaceAddress(known[marketplace]?.source),
      enabled, hasOptions,
      version: entry?.version || 'unknown',
      scope: entry?.scope || 'user',
      installPath,
      installedAt: entry?.installedAt || '',
      description,
      isCached,
      counts,
      dependencies,
      ...(entry?.repository ? { repository: { ...entry.repository, commit: entry.sourceRevision ?? '' } } : {}),
    }
  })
  return rows.filter(row => row !== null)
}
