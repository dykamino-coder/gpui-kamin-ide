import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { findMarketplaceFile } from './manifest-file'

type Entry = Record<string, any>

async function read(file: string): Promise<Entry | null> {
  try { return JSON.parse(await fs.readFile(file, 'utf-8')) }
  catch { return null }
}

/** Read-only discovery. Keep both marketplace and local declarations for one scan only. */
export class PluginScan {
  private known?: Promise<Entry | null>
  private readonly markets = new Map<string, Promise<Map<string, Entry>>>()
  private readonly manifests = new Map<string, Promise<Entry | null>>()

  constructor(readonly signal?: AbortSignal) {}

  private async index(market: string) {
    this.known ??= read(path.join(os.homedir(), '.claude', 'plugins', 'known_marketplaces.json'))
    const root = (await this.known)?.[market]?.installLocation
    this.signal?.throwIfAborted()
    const entries = new Map<string, Entry>()
    if (typeof root !== 'string') return entries
    const catalog = await read(findMarketplaceFile(root) ?? '')
    for (const entry of Array.isArray(catalog?.plugins) ? catalog.plugins : []) {
      if (typeof entry?.name === 'string' && !entries.has(entry.name)) entries.set(entry.name, entry)
    }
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
