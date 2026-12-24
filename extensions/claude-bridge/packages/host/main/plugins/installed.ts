import fs from 'fs'
import os from 'os'
import path from 'path'

type Rows = Record<string, any[]>

export const installedPluginsFile = () => path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json')

/** Rows by `name@marketplace` for lists that only show them. A missing,
 *  unreadable or older file means no plugins. Changes go through PluginRegistry,
 *  which reports such a file instead. */
export function installedPluginRows(): Rows {
  try {
    const data = JSON.parse(fs.readFileSync(installedPluginsFile(), 'utf-8'))
    return data.version === 2 && data.plugins ? data.plugins : {}
  } catch {
    return {}
  }
}

/** Folder of one installed plugin; empty when it is not installed. */
export function installedPluginDir(pluginId: string): string {
  try {
    return JSON.parse(fs.readFileSync(installedPluginsFile(), 'utf-8'))?.plugins?.[pluginId]?.[0]?.installPath || ''
  } catch {
    return ''
  }
}
