import fs from 'fs'
import path from 'path'
import { bridgeHome } from '../bridge-home'

/** Where Bridge keeps its copies of a plugin. */
export function cacheParent(name: string, marketplace: string): string {
  for (const part of [name, marketplace]) {
    if (!part || /[\\/:]/.test(part) || /^[. ]+$/.test(part)) throw new Error('Invalid plugin cache name')
  }
  const { root, pluginCache } = bridgeHome()
  const parent = path.join(pluginCache, marketplace, name)
  for (let p = parent; p !== root; p = path.dirname(p)) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Linked plugin cache directory')
  }
  return parent
}

export function ownedCache(name: string, market: string, target: unknown): target is string {
  if (typeof target !== 'string' || !path.isAbsolute(target)) return false
  try {
    return path.dirname(path.resolve(target)) === cacheParent(name, market) &&
      !!fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()
  } catch { return false }
}
