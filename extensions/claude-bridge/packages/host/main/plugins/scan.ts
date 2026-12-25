import { knownMarketplaces } from '../marketplace/known-store'
import { readMarketplaceAsync } from './marketplace-file'

type Entry = Record<string, any>

/** Read-only discovery. Keep both marketplace and local declarations for one scan only. */
export class PluginScan {
  private known?: ReturnType<typeof knownMarketplaces>
  private readonly markets = new Map<string, Promise<Map<string, Entry>>>()
  private readonly manifests = new Map<string, Promise<Entry | null>>()

  constructor(readonly signal?: AbortSignal) {}

  private async index(market: string) {
    this.known ??= knownMarketplaces()
    const root = this.known[market]?.installLocation
    this.signal?.throwIfAborted()
    const entries = new Map<string, Entry>()
    if (typeof root !== 'string') return entries
    for (const entry of (await readMarketplaceAsync(root))?.plugins ?? []) entries.set(entry.name, entry)
    return entries
  }

  async entry(name: string, market: string) {
    if (!name || !market || market === 'local') return null
    let index = this.markets.get(market)
    if (!index) this.markets.set(market, index = this.index(market))
    return (await index).get(name) ?? null
  }

  manifest(root: string, load: (root: string) => Promise<Entry | null>) {
    let result = this.manifests.get(root)
    if (!result) this.manifests.set(root, result = load(root))
    return result
  }
}
