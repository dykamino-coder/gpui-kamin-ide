import fs from 'fs'
import path from 'path'
import { bridgeHome, claudeHome } from '../bridge-home'
import { installedPluginRows } from './installed'

/** `<name>@<marketplace>`, the key of a plugin in every list of the CLI. */
export function splitPluginId(id: string): { name: string; marketplace: string } {
  const at = id.lastIndexOf('@')
  return at > 0 ? { name: id.slice(0, at), marketplace: id.slice(at + 1) } : { name: id, marketplace: '' }
}

/** The folders a plugin may keep its own data in, by whose they are (the CLI's `getPluginDataDir`). */
export function pluginDataDirs(id: string): { bridge: string; claude: string } {
  const name = id.replace(/[^a-zA-Z0-9\-_]/g, '-')
  return { bridge: path.join(bridgeHome().pluginData, name), claude: path.join(claudeHome().pluginData, name) }
}

/** The one in use. A plugin of Claude Code that has data goes on with it. */
export function pluginDataDir(id: string): string {
  const dirs = pluginDataDirs(id)
  const theirs = !fs.existsSync(dirs.bridge) && fs.existsSync(dirs.claude) && installedPluginRows()[id]?.[0]?.source === 'claude'
  return theirs ? dirs.claude : dirs.bridge
}
