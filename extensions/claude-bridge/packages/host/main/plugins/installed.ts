// What is installed, in every folder Bridge reads plugins from. Its own comes
// first: of a plugin that is in two of them, that one's files, switch and
// options are used.
import type { ExtensionSource } from '@kamin/bridge-contracts/extension-source'
import { bridgeHome, claudeHome } from '../bridge-home'
import { readPluginJson } from './json-file'

export interface InstalledRow {
  source: ExtensionSource
  installPath?: string
  version?: string
  scope?: string
  /** Installed for this folder only. */
  projectPath?: string
  installedAt?: string
  sourceRevision?: string
}

type PluginHome = { source: ExtensionSource; files: ReturnType<typeof bridgeHome> }

/** The folders with plugins, the winning one first. */
export const pluginHomes = (): PluginHome[] => [
  { source: 'bridge', files: bridgeHome() },
  { source: 'claude', files: claudeHome() },
]

const fields = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {}

/** Rows by `name@marketplace`, the used one first. A missing, unreadable or
 *  older list adds nothing. Changes go through PluginRegistry, which reports
 *  such a file instead. */
export function installedPluginRows(): Record<string, InstalledRow[]> {
  const rows = new Map<string, InstalledRow[]>()
  for (const { source, files } of pluginHomes()) {
    const list = fields(readPluginJson(files.installedPlugins))
    if ((list.version ?? 2) !== 2) continue
    for (const [id, entries] of Object.entries(fields(list.plugins))) {
      if (!Array.isArray(entries)) continue
      rows.set(id, [...(rows.get(id) ?? []), ...entries.map((entry) => ({ ...fields(entry), source }))])
    }
  }
  return Object.fromEntries(rows)
}

/** Folder of one installed plugin; empty when it is not installed. */
export const installedPluginDir = (id: string): string => installedPluginRows()[id]?.[0]?.installPath || ''

/** Which plugins the person turned on or off, by id. */
export function pluginSwitches(): Map<string, boolean> {
  const out = new Map<string, boolean>()
  for (const { files } of pluginHomes().reverse()) {
    for (const [id, on] of Object.entries(fields(readPluginJson(files.settings)?.enabledPlugins)))
      if (typeof on === 'boolean') out.set(id, on)
  }
  return out
}

/** The options a person gave a plugin. The first folder that has any holds all
 *  of them. `read` throws where a value that cannot be read must not count as none. */
export function savedPluginOptions(id: string, read: (file: string) => any = readPluginJson): { options: Record<string, unknown>; secrets: Record<string, unknown> } {
  for (const { files } of pluginHomes()) {
    const saved = read(files.settings)?.pluginConfigs?.[id]
    const secrets = read(files.credentials)?.pluginSecrets?.[id]
    if (saved || secrets) return { options: fields(saved?.options), secrets: fields(secrets) }
  }
  return { options: {}, secrets: {} }
}
