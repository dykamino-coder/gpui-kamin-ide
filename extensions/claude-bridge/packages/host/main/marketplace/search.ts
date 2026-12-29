// Plugins of the person's marketplaces by words, from the marketplaces' own
// files on this computer. Nothing is downloaded.
import { setImmediate as nextTurn } from 'node:timers/promises'
import { installedPluginRows } from '../plugins/installed'
import { readMarketplaceAsync } from '../plugins/marketplace-file'
import { knownMarketplaces } from './known-store'

export interface FoundPlugin {
  name: string
  marketplace: string
  description: string
  version: string
  installed: boolean
}
export interface MarketplaceSearch {
  found: FoundPlugin[]
  /** Marketplaces that are known. */
  marketplaces: string[]
  /** Those of them that could not be read. */
  unreadable: string[]
}

const text = (value: unknown): string => typeof value === 'string' ? value : ''

/** Every word must be in the name, the description, the category or a keyword. By name first. */
export async function searchMarketplaces(query: string): Promise<MarketplaceSearch> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const installed = installedPluginRows()
  const known = knownMarketplaces()
  const unreadable: string[] = []
  const found: Array<FoundPlugin & { named: boolean }> = []
  for (const [marketplace, { installLocation }] of Object.entries(known)) {
    const read = installLocation ? await readMarketplaceAsync(installLocation).catch(() => null) : null
    if (!read) unreadable.push(marketplace)
    for (const plugin of read?.plugins ?? []) {
      const name = text(plugin.name)
      const keywords = Array.isArray(plugin.keywords) ? plugin.keywords.map(text) : []
      const all = [name, text(plugin.description), text(plugin.category), ...keywords].join('\n').toLowerCase()
      if (!name || !words.every((word) => all.includes(word))) continue
      found.push({
        name, marketplace, description: text(plugin.description), version: text(plugin.version),
        installed: !!installed[`${name}@${marketplace}`], named: words.some((word) => name.toLowerCase().includes(word)),
      })
    }
    await nextTurn()
  }
  found.sort((a, b) => Number(b.named) - Number(a.named) || a.name.localeCompare(b.name))
  return { found: found.map(({ named: _named, ...plugin }) => plugin), marketplaces: Object.keys(known), unreadable }
}
