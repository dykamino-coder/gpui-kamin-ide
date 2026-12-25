// The marketplaces of every folder Bridge reads plugins from. Its own list has
// the format of Claude Code's `known_marketplaces.json` and wins; the list of
// Claude Code is only read.
import type { ExtensionSource } from '@kamin/bridge-contracts/extension-source'
import { readOwn, writeOwn } from '../own-files'
import { pluginHomes } from '../plugins/installed'
import { readPluginJson } from '../plugins/json-file'

export type MarketplaceSource =
  | { source: 'git'; url: string }
  | { source: 'github'; repo: string }
  | { source: 'directory'; path: string }

export interface MarketplaceEntry {
  source: MarketplaceSource | Record<string, unknown>
  installLocation: string
  lastUpdated: string
  autoUpdate?: boolean
}

/** With whose list it is in. */
export type KnownMarketplace = MarketplaceEntry & { from: ExtensionSource }

export function knownMarketplaces(): Record<string, KnownMarketplace> {
  const known = new Map<string, KnownMarketplace>()
  for (const { source, files } of pluginHomes().reverse()) {
    const list = source === 'bridge' ? readOwn('knownMarketplaces') : readPluginJson(files.knownMarketplaces)
    for (const [name, entry] of Object.entries(list ?? {}))
      if (entry && typeof entry === 'object') known.set(name, { ...entry as MarketplaceEntry, from: source })
  }
  return Object.fromEntries(known)
}

/** Reads Bridge's list, applies a change and writes it back in one synchronous
 *  step, so entries another window saved meanwhile are kept. `change` returns
 *  false to leave the file untouched. */
export function updateOwnMarketplaces(change: (known: Record<string, MarketplaceEntry>) => boolean | void): void {
  const known = readOwn('knownMarketplaces')
  if (change(known) !== false) writeOwn('knownMarketplaces', known)
}
