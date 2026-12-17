// Read/write of `~/.claude/plugins/known_marketplaces.json`. This file is the
// single source of truth for marketplace metadata — Claude Code CLI reads
// the same file, so we must preserve its exact shape.

import os from 'os'
import path from 'path'
import { readJsonFile, UnreadableStateError, writeFileDurably } from '@kamin/bridge-host/main/durable-file'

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

export type KnownMarketplaces = Record<string, MarketplaceEntry>

export function knownMarketplacesPath(): string {
  return path.join(os.homedir(), '.claude', 'plugins', 'known_marketplaces.json')
}

/** {} only when the file does not exist. An unreadable or malformed file
 * throws: treating it as empty would let the next write erase every entry. */
export function readKnownMarketplaces(): KnownMarketplaces {
  const file = knownMarketplacesPath()
  const data = readJsonFile(file)
  if (data === undefined) return {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new UnreadableStateError(file, new Error('not an object'))
  return data as KnownMarketplaces
}

/** Replaced whole (temporary file and rename): the CLI never reads half a file. */
export function writeKnownMarketplaces(data: KnownMarketplaces): void {
  writeFileDurably(knownMarketplacesPath(), JSON.stringify(data, null, 2))
}

/** Reads the current file, applies a change and writes it back in one
 * synchronous step, so entries another writer saved meanwhile are kept.
 * `change` returns false to leave the file untouched. */
export function updateKnownMarketplaces(change: (known: KnownMarketplaces) => boolean | void): KnownMarketplaces {
  const known = readKnownMarketplaces()
  if (change(known) !== false) writeKnownMarketplaces(known)
  return known
}
