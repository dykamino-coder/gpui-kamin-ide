// Bridge's list of marketplaces, in the format of Claude Code's
// `known_marketplaces.json`.
import { changeOwn, readOwn } from '../own-files'

export type MarketplaceSource =
  | { source: 'git'; url: string }
  | { source: 'github'; repo: string }
  | { source: 'directory'; path: string }

export interface MarketplaceEntry {
  source: MarketplaceSource | Record<string, unknown>
  installLocation: string
  lastUpdated: string
  autoUpdate?: boolean
  /** Read-only checkout of an imported catalogue. installLocation holds descriptions only. */
  catalogOrigin?: string
}

export const knownMarketplaces = (): Record<string, MarketplaceEntry> =>
  Object.fromEntries(Object.entries(readOwn('knownMarketplaces')).filter(([, entry]) => entry && typeof entry === 'object'))

/** Edits run against the latest list in the file's write queue. */
export function updateOwnMarketplaces(change: (known: Record<string, MarketplaceEntry>) => boolean | void) {
  return changeOwn('knownMarketplaces', change)
}
