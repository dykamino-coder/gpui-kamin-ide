import fs from 'fs'
import path from 'path'
import { bridgeHome } from '../bridge-home'
import { knownMarketplaces, updateOwnMarketplaces } from './known-store'
import { ownedCache } from '../plugins/cache-paths'
import { changeOwn, readOwn } from '../own-files'
import { assertValidName } from '../validators'
import { forgetApprovals } from '../sync/plugin-hooks'
import { isRecord } from '@kamin/bridge-contracts/is-record'

/** Forgets a marketplace and uninstalls the plugins Bridge installed from it. */
export async function removeMarketplace(name: string): Promise<boolean> {
  assertValidName(name, 'marketplace name')
  const known = knownMarketplaces()
  const entry = known[name]
  if (!entry) return false
  const { plugins: root, marketplaces, pluginSources } = bridgeHome()
  const data = readOwn('installedPlugins')
  const rows = data.plugins === undefined ? {} : data.plugins
  if (!isRecord(rows)) throw new Error('Invalid plugin registry')
  const keep = { ...rows }
  const candidates = new Set<string>()
  const retained = new Set<string>()
  const identity = (dir: string) => process.platform === 'win32' ? dir.toLowerCase() : dir
  function retain(dir: string): void {
    for (let current = path.resolve(dir); !retained.has(identity(current)); current = path.dirname(current)) {
      retained.add(identity(current))
    }
  }
  for (const [id, plugins] of Object.entries(rows)) {
    if (!Array.isArray(plugins)) throw new Error('Invalid plugin entries')
    const remove = id.endsWith('@' + name)
    if (remove) delete keep[id]
    for (const plugin of plugins) {
      const dir = plugin?.installPath
      if (remove && ownedCache(id.slice(0, id.lastIndexOf('@')), name, dir)) candidates.add(dir)
      else if (typeof dir === 'string') retain(dir)
    }
  }
  delete known[name]
  for (const other of Object.values(known)) {
    if (other.installLocation) retain(other.installLocation)
  }
  const clone = path.join(marketplaces, name)
  if ((entry.catalogOrigin || ['git', 'github'].includes(String(entry.source?.source))) && entry.installLocation === clone &&
      [root, marketplaces, clone].every(dir => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())) {
    candidates.add(clone)
  }
  candidates.add(path.join(pluginSources, name))

  // Unregister first. Never remove a payload still referenced after a failed write.
  const changed = Object.keys(keep).length !== Object.keys(rows).length
  const unregister = () => updateOwnMarketplaces(own => {
    if (!own[name] || own[name].installLocation !== entry.installLocation)
      throw new Error('Marketplace changed. Retry the operation.')
    delete own[name]
  })
  if (changed) {
    await changeOwn('installedPlugins', current => {
      if (JSON.stringify(current.plugins) !== JSON.stringify(rows)) throw new Error('Installed plugins changed. Retry the operation.')
      current.plugins = keep
    }, unregister)
  } else await unregister()
  await forgetApprovals(Object.keys(rows).filter(id => !(id in keep)))
  for (const dir of candidates) {
    if (!retained.has(identity(path.resolve(dir)))) await fs.promises.rm(dir, { recursive: true, force: true })
  }
  return changed
}
