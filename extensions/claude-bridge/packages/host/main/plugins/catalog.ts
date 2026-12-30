import path from 'node:path'
import { PLUGIN_MARKETPLACE_CANDIDATES } from '@kamin/bridge-contracts/plugin-manifest'
import { knownMarketplaces, type MarketplaceEntry } from '../marketplace/known-store'
import { catalogFolder } from './imported-folder'
import { readMarketplace, requireMarketplace } from './marketplace-file'

type Entry = Record<string, any>
interface Index {
  entries: Map<string, Entry>
  allowed: Set<string>
}

/** Owned by one registry operation. Never reuse after a marketplace edit. */
export class PluginCatalog {
  private known?: Record<string, MarketplaceEntry>
  private readonly indexes = new Map<string, Index>()

  /** `newer`: folders to read these marketplaces from in place of their own. */
  constructor(private readonly newer: Readonly<Record<string, string>> = {}) {}

  root(market: string): string | undefined {
    if (Object.hasOwn(this.newer, market)) return this.newer[market]
    this.known ??= knownMarketplaces()
    const root = this.known[market]?.installLocation
    return typeof root === 'string' ? root : undefined
  }

  private index(market: string): Index {
    const cached = this.indexes.get(market)
    if (cached) return cached
    const file = readMarketplace(this.root(market))
    const allow = file?.allowCrossMarketplaceDependenciesOn
    const index = {
      entries: new Map<string, Entry>((file?.plugins ?? []).map(row => [row.name, row])),
      allowed: new Set<string>(Array.isArray(allow) ? allow : []),
    }
    this.indexes.set(market, index)
    return index
  }

  /** What the marketplace adds to a plugin that is installed. A marketplace that
   *  is gone or cannot be read adds nothing: the installed copy stands alone. */
  entry(name: string, market: string): Entry | undefined {
    return this.index(market).entries.get(name)
  }

  /** The plugin to take files of: a list that cannot be read is an error here. */
  listed(name: string, market: string): Entry | undefined {
    const entry = this.entry(name, market)
    const root = entry ? undefined : this.root(market)
    if (root) requireMarketplace(root)
    return entry
  }

  /** A plugin at the root needs its scripts and dependencies, but not the
   * catalogue indexes or the separate folders of the other plugins. */
  outsidePlugin(name: string, market: string, source: string): Set<string> | undefined {
    this.known ??= knownMarketplaces()
    const origin = this.known[market]?.catalogOrigin
    if (!origin || path.relative(origin, source)) return
    const skip = new Set(PLUGIN_MARKETPLACE_CANDIDATES.map(file => path.resolve(source, file)))
    for (const entry of this.index(market).entries.values()) {
      if (entry.name === name) continue
      const folder = catalogFolder(entry)
      if (typeof folder === 'string' && folder) skip.add(path.resolve(source, folder))
    }
    return skip
  }

  allows(root: string, target: string): boolean {
    return !root || root === target || this.index(root).allowed.has(target)
  }
}
