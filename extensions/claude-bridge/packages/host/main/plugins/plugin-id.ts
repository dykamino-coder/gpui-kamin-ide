import path from 'path'
import { bridgeHome } from '../bridge-home'

/** `<name>@<marketplace>`, the key of a plugin in every list of the CLI. */
export function splitPluginId(id: string): { name: string; marketplace: string } {
  const at = id.lastIndexOf('@')
  return at > 0 ? { name: id.slice(0, at), marketplace: id.slice(at + 1) } : { name: id, marketplace: '' }
}

/** The folder a plugin keeps its own data in (the CLI's `getPluginDataDir`). */
export const pluginDataDir = (id: string): string =>
  path.join(bridgeHome().pluginData, id.replace(/[^a-zA-Z0-9\-_]/g, '-'))
