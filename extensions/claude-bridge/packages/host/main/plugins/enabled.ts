// Which plugins are installed and on, for every feature that comes from one.
import fs from 'fs'
import path from 'path'
import type { PluginCatalog } from './catalog'
import { readEffectivePluginManifest } from './effective-manifest'
import type { ExtensionSource } from '@kamin/bridge-contracts/extension-source'
import { installedPluginRows, pluginHomes, pluginSwitches, type InstalledRow } from './installed'
import { readPluginJson } from './json-file'
import { splitPluginId } from './plugin-id'
import { PluginScan } from './scan'

/** The install a chat in `cwd` uses: this folder's own, else the person's. */
function installFor(rows: readonly InstalledRow[], cwd: string | undefined): InstalledRow | undefined {
  for (const { source } of pluginHomes()) {
    const own = rows.filter(row => row.source === source && row.installPath)
    const found = own.find(row => cwd && typeof row.projectPath === 'string' && path.relative(cwd, row.projectPath) === '')
      ?? own.find(row => !row.projectPath && (!row.scope || row.scope === 'user' || row.scope === 'managed'))
    if (found) return found
  }
  return undefined
}

/** Where each plugin is, switched off or not. */
export function installedPluginPaths(workspace?: { cwd?: string }): Map<string, { installPath: string; source: ExtensionSource }> {
  const out = new Map<string, { installPath: string; source: ExtensionSource }>()
  for (const [key, rows] of Object.entries(installedPluginRows())) {
    const row = workspace ? installFor(rows, workspace.cwd) : rows[0]
    if (typeof row?.installPath === 'string') out.set(key, { installPath: row.installPath, source: row.source })
  }
  return out
}

/** A plugin that is both installed (its folder is there) and switched on. */
export interface InstalledPlugin {
  /** Whose folder it comes from. */
  source: ExtensionSource
  /** Plugin name as used in marketplace (no `@marketplace` suffix). */
  name: string
  /** Marketplace name (the suffix after `@` in the installed_plugins key). */
  marketplace: string
  /** Composite key `"name@marketplace"` — the form used in enabledPlugins. */
  key: string
  /** Absolute path to the plugin's cache directory (contains `.claude-plugin/`,
   *  optional `.mcp.json`, `.lsp.json`, etc.). */
  installPath: string
}

/** Claude's runtime component/MCP namespace is the plugin name, without its
 * marketplace suffix. Refuse a proposed enabled set that would therefore be
 * ambiguous instead of silently routing tools to whichever entry was read
 * first. */
export function assertUniqueEnabledPluginNames(pluginIds: Iterable<string>): void {
  const byName = new Map<string, string[]>()
  for (const pluginId of new Set(pluginIds)) {
    const { name } = splitPluginId(pluginId)
    const bucket = byName.get(name) ?? []
    bucket.push(pluginId)
    byName.set(name, bucket)
  }
  for (const [name, ids] of [...byName].sort(([a], [b]) => a.localeCompare(b))) {
    ids.sort((a, b) => a.localeCompare(b))
    if (ids.length > 1) {
      throw new Error(
        `Plugin namespace "${name}" conflict: ${ids[0]} and ${ids[1]} cannot be enabled together. `
        + 'Disable one of them first.',
      )
    }
  }
}

/** Legacy settings may already contain two enabled `name@marketplace` keys.
 * Keep the runtime safe and deterministic: an explicit `true` beats an
 * implicit default-enabled entry, then Bridge's own plugin beats another's, and
 * the lexicographically smaller id wins.
 * New mutations are rejected by assertUniqueEnabledPluginNames instead. */
export function selectPluginNamespaceWinners(
  plugins: readonly InstalledPlugin[],
  explicitlyEnabledKeys: ReadonlySet<string>,
): InstalledPlugin[] {
  const order = pluginHomes().map(home => home.source)
  const ranked = [...plugins].sort((a, b) => {
    const explicitDelta = Number(explicitlyEnabledKeys.has(b.key)) - Number(explicitlyEnabledKeys.has(a.key))
    return explicitDelta || order.indexOf(a.source) - order.indexOf(b.source) || a.key.localeCompare(b.key)
  })
  const claimed = new Set<string>()
  const winners: InstalledPlugin[] = []
  for (const plugin of ranked) {
    if (claimed.has(plugin.name)) continue
    claimed.add(plugin.name)
    winners.push(plugin)
  }
  return winners.sort((a, b) => a.key.localeCompare(b.key))
}

/** List plugins that are BOTH installed (listed in one of the plugin folders
 *  with a valid `installPath` on disk) AND enabled (not switched off).
 *
 *  Single source of truth for every plugin-sourced feature: MCP servers, LSP
 *  servers, skills, agents, commands. Do NOT scan `marketplaces/` subfolders
 *  yourself — different CLI versions lay them out differently (cache/ vs
 *  marketplaces/external_plugins/ vs marketplaces/plugins/mcp/), and this
 *  helper normalises over all of them by trusting `installPath`. */
export async function listEnabledInstalledPlugins(workspace?: { cwd?: string }, catalog?: PluginCatalog | PluginScan): Promise<InstalledPlugin[]> {
  const installedMap = installedPluginPaths(workspace)
  const enabled = pluginSwitches()
  if (workspace?.cwd) {
    for (const file of ['settings.json', 'settings.local.json']) {
      const overrides = readPluginJson(path.join(workspace.cwd, '.claude', file))?.enabledPlugins
      for (const [id, value] of Object.entries(overrides ?? {})) {
        if (typeof value !== 'boolean') continue
        if (value === false || !enabled.has(id)) enabled.set(id, value)
      }
    }
  }
  const out: InstalledPlugin[] = []
  const signal = catalog instanceof PluginScan ? catalog.signal : undefined
  for (const [key, entry] of installedMap) {
    signal?.throwIfAborted()
    if (enabled.get(key) === false) continue
    if (!entry.installPath) continue
    if (!fs.existsSync(entry.installPath)) continue

    const { name, marketplace } = splitPluginId(key)
    // An explicit settings value wins. Otherwise `defaultEnabled: false`
    // from the marketplace entry (which itself wins over plugin.json) keeps
    // externally-installed opt-in plugins inert until the user enables them.
    if (!enabled.has(key)) {
      const manifest = await readEffectivePluginManifest(entry.installPath, name, marketplace, catalog)
      signal?.throwIfAborted()
      if (manifest.defaultEnabled === false) continue
    }
    out.push({ name, marketplace, key, installPath: entry.installPath, source: entry.source })
  }
  const explicitlyEnabled = new Set(
    [...enabled].filter(([, value]) => value === true).map(([key]) => key),
  )
  const winners = selectPluginNamespaceWinners(out, explicitlyEnabled)
  if (winners.length !== out.length) {
    const selected = new Set(winners.map(plugin => plugin.key))
    const ignored = out.filter(plugin => !selected.has(plugin.key)).map(plugin => plugin.key).sort()
    console.warn(`[plugins] Ignoring duplicate enabled plugin namespace(s): ${ignored.join(', ')}`)
  }
  return winners
}

/** Existing `bin/` directories from every enabled plugin, in deterministic
 * order. Claude Code prepends these to Bash PATH; the bridge shell runs on the
 * client host, so it must reproduce that part of the plugin harness there. */
export async function listEnabledPluginBinDirs(): Promise<string[]> {
  // Every Bash/PowerShell call needs this list; recomputing it read two JSON
  // files, plugin manifests and one stat per plugin (~17 ms on Windows). Both
  // files that decide it change on every plugin install/enable/disable, so
  // their stat is the cache key.
  const key = pluginStateKey()
  if (binDirsCache && binDirsCache.key === key) return binDirsCache.dirs
  const plugins = await listEnabledInstalledPlugins()
  const dirs = plugins
    .map(plugin => path.join(plugin.installPath, 'bin'))
    .filter(binDir => {
      try { return fs.statSync(binDir).isDirectory() } catch { return false }
    })
    .sort()
  binDirsCache = { key, dirs }
  return dirs
}

let binDirsCache: { key: string; dirs: string[] } | null = null

function pluginStateKey(): string {
  return pluginHomes()
    .flatMap(({ files }) => [files.settings, files.installedPlugins])
    .map(file => {
      try {
        const s = fs.statSync(file)
        return `${s.mtimeMs}:${s.size}`
      } catch {
        return '-'
      }
    })
    .join('|')
}
