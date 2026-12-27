// The JSON files Bridge keeps for itself in its own folder. Of one that cannot
// be read the person is told, and a change keeps it aside (SettingsFile), except
// for the settings: a new file would no longer say that hooks are missing.
import path from 'path'
import { bridgeHome } from './bridge-home'
import { restoredMarketplaces } from './marketplace/rebuild'
import { SettingsFile } from './settings-file'

const LOST = {
  settings: 'Mend or delete the file: until then your hooks are unknown, and the tools of your agents are refused.',
  credentials: 'Enter the secrets of your plugins and sign in to your connectors again.',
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
  if (!kept) files.set(file, kept = new SettingsFile(file, LOST[name], name !== 'settings', name === 'knownMarketplaces' ? restoredMarketplaces : undefined))
  return kept
}

/** Empty when there is none yet, or when it cannot be read. */
export function readOwn(name: OwnFile): Record<string, any> {
  const stored = ownFile(name).read()
  return stored === undefined || stored === 'unreadable' ? {} : stored
}

/** An edit sees the latest committed object. Returning false skips the write. */
export async function changeOwn(name: OwnFile, edit: (data: Record<string, any>) => boolean | void): Promise<void> {
  const target = ownFile(name)
  try { await target.change(edit) } catch (error) {
    throw new Error(`${path.basename(target.file)} was not saved: ${error instanceof Error ? error.message : error}`, { cause: error })
  }
}

/** Throws when the file did not reach the disk. */
export function writeOwn(name: OwnFile, value: Record<string, any>): void {
  const target = ownFile(name)
  try { target.save(value) } catch (error) {
    throw new Error(`${path.basename(target.file)} was not saved: ${error instanceof Error ? error.message : error}`, { cause: error })
  }
}

/** Read at the front of the same queue that replaces the connector file.
 * An unchanged entry skips the write, including any unreadable-file move. */
export async function changeConnectorsFile(change: (data: Record<string, any>) => boolean) {
  const target = ownFile('connectors')
  await target.commit(() => {
    const stored = target.read()
    const data = stored === undefined || stored === 'unreadable' ? {} : stored
    return change(data) ? data : undefined
  })
}
