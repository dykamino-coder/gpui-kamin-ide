import path from 'path'
import { readKnownMarketplaces, type KnownMarketplaces } from '../marketplace/known-store'
import { readJsonObject } from '@kamin/bridge-host/main/json-settings'

type Entry = Record<string, any>
interface Index {
  entries: Map<string, Entry>
  allowed: Set<string>
}

/** Owned by one registry operation. Never reuse after a marketplace edit. */
export class PluginCatalog {
  private known?: KnownMarketplaces
  private readonly indexes = new Map<string, Index>()

  root(market: string): string | undefined {
    this.known ??= readKnownMarketplaces()
    const root = this.known[market]?.installLocation
    return typeof root === 'string' ? root : undefined
  }

  private index(market: string): Index {
    const cached = this.indexes.get(market)
    if (cached) return cached
    const root = this.root(market)
    const file = root ? readJsonObject(path.join(root, '.claude-plugin', 'marketplace.json')) : {}
    const entries = new Map<string, Entry>()
    for (const row of Array.isArray(file.plugins) ? file.plugins : []) {
      if (typeof row?.name === 'string' && !entries.has(row.name)) entries.set(row.name, row)
    }
    const allow = file.allowCrossMarketplaceDependenciesOn
    const index = { entries, allowed: new Set<string>(Array.isArray(allow) ? allow : []) }
    this.indexes.set(market, index)
    return index
  }

  entry(name: string, market: string): Entry | undefined {
    return this.index(market).entries.get(name)
  }

  allows(root: string, target: string): boolean {
    return !root || root === target || this.index(root).allowed.has(target)
  }
}
