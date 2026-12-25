// The JSON files Bridge keeps for itself in its own folder. Of one that cannot
// be read the person is told, and a change keeps it aside (SettingsFile).
import path from 'path'
import { bridgeHome } from './bridge-home'
import { SettingsFile } from './settings-file'

const LOST = {
  settings: 'Turn plugins on or off, set their options and add your hooks again.',
  credentials: 'Enter the secrets of your plugins again.',
  installedPlugins: 'Install again the plugins you added in Bridge.',
  knownMarketplaces: 'Add again the marketplaces you added in Bridge.',
  connectors: 'Add your connectors again.',
  sources: 'The list of what you can bring from other programs starts anew.',
}
type OwnFile = keyof typeof LOST

const files = new Map<string, SettingsFile>()

function ownFile(name: OwnFile): SettingsFile {
  const file = bridgeHome()[name]
  let kept = files.get(file)
  if (!kept) files.set(file, kept = new SettingsFile(file, LOST[name]))
  return kept
}

/** Empty when there is none yet, or when it cannot be read. */
export function readOwn(name: OwnFile): Record<string, any> {
  const stored = ownFile(name).read()
  return stored === undefined || stored === 'unreadable' ? {} : stored
}

/** Throws when the file did not reach the disk. */
export function writeOwn(name: OwnFile, value: Record<string, any>): void {
  const target = ownFile(name)
  try { target.save(value) } catch (error) {
    throw new Error(`${path.basename(target.file)} was not saved: ${error instanceof Error ? error.message : error}`, { cause: error })
  }
}
