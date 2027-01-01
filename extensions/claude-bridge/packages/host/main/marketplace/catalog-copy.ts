// Import only catalogue files. The ordinary transfer transaction publishes them
// together, leaving the last readable copy in place on a failed refresh.
import fs from 'node:fs'
import path from 'node:path'
import { PLUGIN_MARKETPLACE_CANDIDATES } from '@kamin/bridge-contracts/plugin-manifest'
import { checkOut, gitSource } from '../plugins/source'
import { assertValidGitUrl } from '../validators'
import { knownMarketplaces, type MarketplaceEntry } from './known-store'
import { bridgeHome } from '../bridge-home'
import { trustedFolder } from '../catalog-icons/local'
import { marketplaceFiles, pluginManifestObjectAsync } from '../plugins/manifest-file'
import { readPluginJsonAsync } from '../plugins/json-file'
import { withSourcesLock } from '../sources/lock'
import type { CopyReport } from '../sources/found'
import { copyTree } from '../sources/tree'
import { isRecord } from '@kamin/bridge-contracts/is-record'

// Some catalogues have no index. Keep the same two levels the browser lists
// and describe them without copying the contents of each plugin.
async function describeFolders(root: string): Promise<Buffer> {
  const plugins: object[] = []
  async function list(parent: string, nested: boolean) {
    if (!await trustedFolder(root, parent)) return
    for (const file of await fs.promises.readdir(parent, { withFileTypes: true })) {
      if (!file.isDirectory()) continue
      const dir = path.join(parent, file.name)
      const manifest = await pluginManifestObjectAsync(dir)
      if (manifest || fs.existsSync(path.join(dir, 'commands'))) {
        const { name, description, version, author, keywords } = manifest ?? {}
        plugins.push({ name: name || file.name, description, version, author, keywords,
          source: './' + path.relative(root, dir).split(path.sep).join('/') })
      } else if (!nested) await list(dir, true)
    }
  }
  await list(path.join(root, 'plugins'), false)
  if (!plugins.length) throw new Error('The source folder has no marketplace description.')
  return Buffer.from(JSON.stringify({ plugins }))
}

export async function copyCatalog(from: string, to: string, transfer?: { report: CopyReport; publish(): Promise<void> }): Promise<boolean> {
  const files = marketplaceFiles(from)
  const descriptions = new Map<string, Buffer>()
  if (!files.length) descriptions.set(PLUGIN_MARKETPLACE_CANDIDATES[0]!, await describeFolders(from))
  const home = bridgeHome().plugins
  await fs.promises.mkdir(home, { recursive: true })
  const stage = await fs.promises.mkdtemp(path.join(home, '.catalog-'))
  try {
    for (const file of files) {
      if (!await trustedFolder(from, file) || !(await fs.promises.stat(file)).isFile()) {
        throw new Error('A marketplace description is outside its source folder.')
      }
      descriptions.set(path.relative(from, file), await fs.promises.readFile(file))
    }
    let changed = descriptions.size !== marketplaceFiles(to).length
    for (const [relative, contents] of descriptions) {
      const target = path.join(stage, relative)
      await fs.promises.mkdir(path.dirname(target), { recursive: true })
      await fs.promises.writeFile(target, contents)
      const json = await readPluginJsonAsync(target)
      if (!isRecord(json)) throw new Error('The marketplace description could not be read.')
      const old = path.join(to, relative)
      changed ||= !await trustedFolder(to, old) || !contents.equals(await fs.promises.readFile(old))
    }
    // Even an unchanged snapshot can be newly registered. Keep a replacement
    // reversible until the registry accepts it.
    if (changed) await copyTree(stage, to, transfer ?? {
      report: { step: () => {}, kept: new Set(), warn: note => console.warn(note) },
    })
    else await transfer?.publish()
    return changed
  } finally {
    await fs.promises.rm(stage, { recursive: true, force: true })
  }
}

/** Never pull in another application's checkout or in a descriptions-only folder. */
export async function refreshCatalog(entry: MarketplaceEntry, to = entry.installLocation): Promise<boolean> {
  const origin = entry.catalogOrigin!
  const publish = (from: string) => withSourcesLock(async () => {
    const name = path.basename(entry.installLocation)
    const live = knownMarketplaces()[name]
    if (entry.installLocation !== path.join(bridgeHome().marketplaces, name) ||
        live?.installLocation !== entry.installLocation || live.catalogOrigin !== origin) {
      throw new Error('This marketplace has changed. Open it again.')
    }
    return copyCatalog(from, to)
  })
  if (marketplaceFiles(origin).length || fs.existsSync(path.join(origin, 'plugins'))) return publish(origin)
  const source = gitSource(entry.source)
  const missing = new Error('Reconnect to the original folder or repository to update this marketplace.')
  if (source.kind !== 'git') throw missing
  const temp = await fs.promises.mkdtemp(path.join(bridgeHome().plugins, '.refresh-'))
  try {
    try {
      assertValidGitUrl(source.url)
      await checkOut(temp, source, source.url, { files: PLUGIN_MARKETPLACE_CANDIDATES })
    } catch { throw missing }
    return await publish(temp)
  } finally {
    await fs.promises.rm(temp, { recursive: true, force: true })
  }
}
