import fs from 'fs'
import os from 'os'
import path from 'path'
import { readKnownMarketplaces, writeKnownMarketplaces } from './known-store'
import { ownedCache } from '@kamin/bridge-host/main/plugins/cache-paths'
import { readJsonObject, writeJsonAtomic } from '@kamin/bridge-host/main/json-settings'
import { assertValidName } from '@kamin/bridge-host/main/validators'

export function removeMarketplace(name: string): boolean {
  assertValidName(name, 'marketplace name')
  const known = readKnownMarketplaces()
  if (!Object.hasOwn(known, name)) return false
  const entry = known[name]!
  const root = path.join(os.homedir(), '.claude', 'plugins')
  const installedFile = path.join(root, 'installed_plugins.json')
  const data = readJsonObject(installedFile)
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
  delete known[name]
  for (const other of Object.values(known)) {
    if (other.installLocation) retain(other.installLocation)
  }
  const clone = path.join(root, 'marketplaces', name)
  if (['git', 'github'].includes(String(entry.source?.source)) && entry.installLocation === clone &&
      [root, path.dirname(clone), clone].every(dir => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())) {
    candidates.add(clone)
  }

  // Unregister first. Never remove a payload still referenced after a failed write.
  const changed = Object.keys(keep).length !== Object.keys(rows).length
  if (changed) writeJsonAtomic(installedFile, { ...data, plugins: keep })
  try { writeKnownMarketplaces(known) }
  catch (error) {
    if (changed) writeJsonAtomic(installedFile, data)
    throw error
  }
  for (const dir of candidates) {
    if (!retained.has(identity(path.resolve(dir)))) fs.rmSync(dir, { recursive: true, force: true })
  }
  return changed
}
