// What is installed in Bridge, with its switches and options.
import { bridgeHome } from '../bridge-home'
import { readPluginJson } from './json-file'

export interface InstalledRow {
  installPath?: string
  version?: string
  scope?: string
  /** Installed for this folder only. */
  projectPath?: string
  installedAt?: string
  lastUpdated?: string
  sourceRevision?: string
}

const fields = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {}

/** Rows by `name@marketplace`. A missing, unreadable or older list adds
 *  nothing. Changes go through PluginRegistry, which reports such a file instead. */
export function installedPluginRows(): Record<string, InstalledRow[]> {
  const list = fields(readPluginJson(bridgeHome().installedPlugins))
  if ((list.version ?? 2) !== 2) return {}
  return Object.fromEntries(Object.entries(fields(list.plugins)).filter(([, entries]) => Array.isArray(entries))
    .map(([id, entries]) => [id, entries.map(fields)]))
}

/** Folder of one installed plugin; empty when it is not installed. */
export const installedPluginDir = (id: string): string => installedPluginRows()[id]?.[0]?.installPath || ''

/** Which plugins the person turned on or off, by id. */
export function pluginSwitches(): Map<string, boolean> {
  return new Map(Object.entries(fields(readPluginJson(bridgeHome().settings)?.enabledPlugins))
    .filter((one): one is [string, boolean] => typeof one[1] === 'boolean'))
}

/** The options a person gave a plugin. `read` throws where a value that cannot
 *  be read must not count as none. */
export function savedPluginOptions(id: string, read: (file: string) => any = readPluginJson): { options: Record<string, unknown>; secrets: Record<string, unknown> } {
  const { settings, credentials } = bridgeHome()
  return { options: fields(read(settings)?.pluginConfigs?.[id]?.options), secrets: fields(read(credentials)?.pluginSecrets?.[id]) }
}
