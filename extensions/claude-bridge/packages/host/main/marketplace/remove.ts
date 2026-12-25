import fs from 'fs'
import path from 'path'
import { bridgeHome } from '../bridge-home'
import { knownMarketplaces, updateOwnMarketplaces } from './known-store'
import { ownedCache } from '../plugins/cache-paths'
import { installedPluginRows } from '../plugins/installed'
import { readOwn, writeOwn } from '../own-files'
import { assertValidName } from '../validators'

/** Forgets a marketplace and uninstalls the plugins Bridge installed from it. */
export function removeMarketplace(name: string): boolean {
  assertValidName(name, 'marketplace name')
  const known = knownMarketplaces()
  const entry = known[name]
  if (!entry) return false
  if (entry.from !== 'bridge') throw new Error(name + ' is a marketplace of Claude Code. Remove it there.')
  const { plugins: root, marketplaces, pluginSources } = bridgeHome()
  const data = readOwn('installedPlugins')
  const rows = data.plugins === undefined ? {} : data.plugins
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new Error('Invalid plugin registry')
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
  // Plugins of Claude Code stay, and removing Bridge's copy must not start one.
  const settings = readOwn('settings')
  const theirs = Object.entries(installedPluginRows()).flatMap(([id, all]) =>
    all.filter(row => row.source !== 'bridge').map(row => ({ id, dir: row.installPath })))
  for (const { dir } of theirs) if (dir) retain(dir)
  const left = theirs.map(({ id }) => id).filter(id => Object.hasOwn(rows, id) && !Object.hasOwn(keep, id))
  delete known[name]
  for (const other of Object.values(known)) {
    if (other.installLocation) retain(other.installLocation)
  }
  const clone = path.join(marketplaces, name)
  if (['git', 'github'].includes(String(entry.source?.source)) && entry.installLocation === clone &&
      [root, marketplaces, clone].every(dir => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())) {
    candidates.add(clone)
  }
  candidates.add(path.join(pluginSources, name))

  // Unregister first. Never remove a payload still referenced after a failed write.
  const changed = Object.keys(keep).length !== Object.keys(rows).length
  if (left.length) {
    settings.enabledPlugins = { ...settings.enabledPlugins, ...Object.fromEntries(left.map(id => [id, false])) }
    writeOwn('settings', settings)
  }
  if (changed) writeOwn('installedPlugins', { ...data, plugins: keep })
  try { updateOwnMarketplaces(own => { delete own[name] }) }
  catch (error) {
    if (changed) writeOwn('installedPlugins', data)
    throw error
  }
  for (const dir of candidates) {
    if (!retained.has(identity(path.resolve(dir)))) fs.rmSync(dir, { recursive: true, force: true })
  }
  return changed
}
