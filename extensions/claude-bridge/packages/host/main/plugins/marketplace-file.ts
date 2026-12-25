// What a marketplace lists. It can carry a catalogue for each program: every
// plugin is listed once, as the first catalogue that names it describes it.
import { marketplaceFiles } from './manifest-file'
import { readPluginJson, readPluginJsonAsync } from './json-file'
import { marketplaceEntries } from './source'

export interface Marketplace {
  name?: string
  owner?: { name?: string }
  allowCrossMarketplaceDependenciesOn?: unknown
  plugins: any[]
}

const isCatalogue = (value: any): boolean => !!value && typeof value === 'object' && !Array.isArray(value)

function together(read: unknown[]): Marketplace | null {
  const files = read.filter(isCatalogue) as object[]
  if (!files.length) return null
  // Each file completes the folder names of its own rows; then a name counts once.
  return { ...files[0], plugins: marketplaceEntries({ plugins: files.flatMap(marketplaceEntries) }) }
}

/** Null without a readable catalogue. One that cannot be read is named in Logs. */
export const readMarketplace = (root: string | undefined): Marketplace | null =>
  together(root ? marketplaceFiles(root).map(readPluginJson) : [])

/** The same for a scan that can be cancelled. */
export const readMarketplaceAsync = async (root: string): Promise<Marketplace | null> =>
  together(await Promise.all(marketplaceFiles(root).map(readPluginJsonAsync)))

/** For a change: a catalogue that is there and cannot be read is an error, not an empty one. */
export function requireMarketplace(root: string): Marketplace {
  const marketplace = readMarketplace(root)
  if (!marketplace && marketplaceFiles(root).length) throw new Error('Expected a JSON object in marketplace.json')
  return marketplace ?? { plugins: [] }
}
