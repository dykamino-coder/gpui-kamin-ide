// What is installed in Bridge, with its switches and options.
import path from 'node:path'
import fs from 'node:fs'
import type { GitPlace } from '@kamin/bridge-contracts/extension-item'
import { bridgeHome } from '../bridge-home'
import { presentOr } from '../components/folders'
import { readPluginJson } from './json-file'
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { errorText } from '@kamin/bridge-contracts/error-text'

export interface InstalledRow {
  installPath?: string
  version?: string
  scope?: string
  /** Installed for this folder only. */
  projectPath?: string
  installedAt?: string
  lastUpdated?: string
  sourceRevision?: string
  /** Where a plugin of no marketplace is downloaded from. */
  repository?: GitPlace
}

const fields = (value: unknown): Record<string, any> =>
  isRecord(value) ? value : {}

/** Rows by `name@marketplace`. A missing, unreadable or older list adds
 *  nothing. Changes go through PluginRegistry, which reports such a file instead. */
export function installedPluginRows(): Record<string, InstalledRow[]> {
  const list = fields(readPluginJson(bridgeHome().installedPlugins))
  if ((list.version ?? 2) !== 2) return {}
  return Object.fromEntries(Object.entries(fields(list.plugins)).filter(([, entries]) => Array.isArray(entries))
    .map(([id, entries]) => [id, entries.map(fields)]))
}

/** For a list that must not just miss the plugins of a file it cannot read. */
export async function requirePluginList(): Promise<void> {
  const raw = await presentOr(fs.promises.readFile(bridgeHome().installedPlugins, 'utf-8'), '{}')
  try {
    JSON.parse(raw)
  } catch (error) {
    throw new Error(`installed_plugins.json could not be read: ${errorText(error)}`)
  }
}

/** Folder of one installed plugin; empty when it is not installed. */
export const installedPluginDir = (id: string): string => installedPluginRows()[id]?.[0]?.installPath || ''

/** Which plugins the person turned on or off, by id. */
export function pluginSwitches(): Map<string, boolean> {
  return new Map(Object.entries(fields(readPluginJson(bridgeHome().settings)?.enabledPlugins))
    .filter((one): one is [string, boolean] => typeof one[1] === 'boolean'))
}

/** A plugin option that says nothing. */
export const emptyOption = (value: unknown): boolean =>
  value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)

/** The options a person gave a plugin. `read` throws where a value that cannot
 *  be read must not count as none. */
export function savedPluginOptions(id: string, read: (file: string) => any = readPluginJson): { options: Record<string, unknown>; secrets: Record<string, unknown> } {
  const { settings, credentials } = bridgeHome()
  return { options: fields(read(settings)?.pluginConfigs?.[id]?.options), secrets: fields(read(credentials)?.pluginSecrets?.[id]) }
}

/** The install a chat in `cwd` uses: this folder's own, else the person's. */
export function installFor(rows: readonly InstalledRow[], cwd: string | undefined): InstalledRow | undefined {
  const present = rows.filter(row => row.installPath)
  return present.find(row => cwd && typeof row.projectPath === 'string' && path.relative(cwd, row.projectPath) === '')
    ?? present.find(row => !row.projectPath && (!row.scope || row.scope === 'user' || row.scope === 'managed'))
}
