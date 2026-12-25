// What a marketplace lists. It can carry a catalogue for each program: every
// plugin is listed once, as the first catalogue that names it describes it.
import { marketplaceFiles } from './manifest-file'
import { readPluginJson } from './json-file'
import { marketplaceEntries } from './source'

export interface Marketplace {
  name?: string
  owner?: { name?: string }
  allowCrossMarketplaceDependenciesOn?: unknown
  plugins: any[]
}

const isCatalogue = (value: any): boolean => !!value && typeof value === 'object' && !Array.isArray(value)

/** Null without a readable catalogue. One that cannot be read is named in Logs. */
export function readMarketplace(root: string | undefined): Marketplace | null {
  const files = root ? marketplaceFiles(root).map(readPluginJson).filter(isCatalogue) : []
  if (!files.length) return null
  // Each file completes the folder names of its own rows; then a name counts once.
  return { ...files[0], plugins: marketplaceEntries({ plugins: files.flatMap(marketplaceEntries) }) }
}

/** For a change: a catalogue that is there and cannot be read is an error, not an empty one. */
export function requireMarketplace(root: string): Marketplace {
  const marketplace = readMarketplace(root)
  if (!marketplace && marketplaceFiles(root).length) throw new Error('Expected a JSON object in marketplace.json')
  return marketplace ?? { plugins: [] }
}
