// Bridge's list of marketplaces, in the format of Claude Code's
// `known_marketplaces.json`.
import { readOwn, writeOwn } from '../own-files'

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

export const knownMarketplaces = (): Record<string, MarketplaceEntry> =>
  Object.fromEntries(Object.entries(readOwn('knownMarketplaces')).filter(([, entry]) => entry && typeof entry === 'object'))

/** Reads the list, applies a change and writes it back in one synchronous
 *  step, so entries another window saved meanwhile are kept. `change` returns
 *  false to leave the file untouched. */
export function updateOwnMarketplaces(change: (known: Record<string, MarketplaceEntry>) => boolean | void): void {
  const known = readOwn('knownMarketplaces')
  if (change(known) !== false) writeOwn('knownMarketplaces', known)
}
