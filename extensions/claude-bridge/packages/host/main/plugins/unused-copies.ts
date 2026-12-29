// Copies of plugins that the list of installed ones no longer names: an update
// and a transfer put the new copy beside the old one. Another window may still
// have a chat on the old copy, or a new copy that it has not listed yet, so an
// unnamed copy is marked first and removed at a start a week later.
import fs from 'node:fs'
import path from 'node:path'
import { bridgeHome } from '../bridge-home'
import { readJsonObject } from '../json-settings'
import { installedPluginRows } from './installed'

const KEPT_MS = 7 * 24 * 60 * 60_000
/** In the copy; its time is when the copy was first seen unnamed. */
export const UNUSED_MARK = '.kbridge-unused'

const foldersIn = async (folder: string): Promise<string[]> =>
  (await fs.promises.readdir(folder, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map(({ name }) => path.join(folder, name))

const CACHE = '/plugins/cache/'
/** Its place in the cache; the same home may be mounted elsewhere, where the list was written. */
function inCache(file: string): string[] {
  const all = `${file.replaceAll('\\', '/').toLowerCase()}/`
  const at = all.lastIndexOf(CACHE)
  return at < 0 ? [] : [all.slice(at + CACHE.length)]
}

async function settle(copy: string, named: boolean): Promise<void> {
  const mark = path.join(copy, UNUSED_MARK)
  const since = fs.statSync(mark, { throwIfNoEntry: false })?.mtimeMs
  if (named) await fs.promises.rm(mark, { force: true })
  else if (since === undefined) await fs.promises.writeFile(mark, '')
  else if (Date.now() - since > KEPT_MS) await fs.promises.rm(copy, { recursive: true, force: true })
}

export async function removeUnusedCopies(): Promise<void> {
  const { installedPlugins, pluginCache } = bridgeHome()
  if (!fs.existsSync(pluginCache)) return
  // A list that cannot be read names nothing, and says nothing of what is used.
  if ((readJsonObject(installedPlugins).version ?? 2) !== 2) return
  const used = Object.values(installedPluginRows()).flat().flatMap(({ installPath }) => inCache(installPath ?? ''))
  const named = (copy: string) => inCache(copy).some((here) => used.some((file) => file.startsWith(here) || here.startsWith(file)))
  for (const marketplace of await foldersIn(pluginCache))
    for (const plugin of await foldersIn(marketplace))
      for (const copy of await foldersIn(plugin))
        await settle(copy, named(copy)).catch((error) => console.warn(`[plugins] ${copy} could not be removed`, String(error)))
}
