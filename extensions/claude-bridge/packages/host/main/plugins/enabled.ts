// Which plugins are installed and on, for every feature that comes from one.
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { PluginCatalog } from './catalog'
import { readEffectivePluginManifest } from './effective-manifest'
import { installedPluginsFile } from './installed'
import { splitPluginId } from './plugin-id'
import { PluginScan } from './scan'

/** Load `~/.claude/settings.json:enabledPlugins` → Map<"name@marketplace", bool>.
 *  Missing entry defaults to enabled. Explicit `false` means user has
 *  toggled the plugin off — its commands/agents/skills must not show up. */
async function loadEnabledPluginsMap(settingsPath = path.join(os.homedir(), '.claude', 'settings.json')): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>()
  let raw: string
  try { raw = await fs.promises.readFile(settingsPath, 'utf-8') } catch { return out }
  try {
    const data = JSON.parse(raw)
    const ep = data?.enabledPlugins
    if (ep && typeof ep === 'object') {
      for (const [k, v] of Object.entries(ep)) {
        if (typeof v === 'boolean') out.set(k, v)
      }
    }
  } catch { /* malformed */ }
  return out
}

/** Raw map loader — exported for callers that need the unfiltered set
 *  (e.g. `plugins:list-installed`, which shows disabled plugins too). */
export async function loadInstalledPluginsMap(workspace?: { cwd?: string }): Promise<Map<string, { installPath: string }>> {
  const out = new Map<string, { installPath: string }>()
  let raw: string
  try { raw = await fs.promises.readFile(installedPluginsFile(), 'utf-8') } catch { return out }
  try {
    const data = JSON.parse(raw)
    if (data?.version !== 2 || !data?.plugins) return out
    for (const [key, entries] of Object.entries(data.plugins)) {
      if (!Array.isArray(entries)) continue
      let installed = entries[0]
      if (workspace) {
        const projectInstall = entries.find(entry => entry?.installPath && workspace.cwd
          && typeof entry.projectPath === 'string' && path.relative(workspace.cwd, entry.projectPath) === '')
        installed = projectInstall ?? entries.find(entry => entry?.installPath && !entry.projectPath
          && (!entry.scope || entry.scope === 'user' || entry.scope === 'managed'))
      }
      if (typeof installed?.installPath === 'string') out.set(key, { installPath: installed.installPath })
    }
  } catch { /* malformed */ }
  return out
}

/** A plugin entry from `~/.claude/plugins/installed_plugins.json` that is
 *  both installed (cache directory present) and enabled by the user's
 *  `~/.claude/settings.json:enabledPlugins` toggle. */
export interface InstalledPlugin {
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
 * implicit default-enabled entry, then the lexicographically smaller id wins.
 * New mutations are rejected by assertUniqueEnabledPluginNames instead. */
export function selectPluginNamespaceWinners(
  plugins: readonly InstalledPlugin[],
  explicitlyEnabledKeys: ReadonlySet<string>,
): InstalledPlugin[] {
  const ranked = [...plugins].sort((a, b) => {
    const explicitDelta = Number(explicitlyEnabledKeys.has(b.key)) - Number(explicitlyEnabledKeys.has(a.key))
    return explicitDelta || a.key.localeCompare(b.key)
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

/** List plugins that are BOTH installed (present in `installed_plugins.json`
 *  v2 with a valid `installPath` on disk) AND enabled (not explicitly set to
 *  `false` in `~/.claude/settings.json:enabledPlugins`).
 *
 *  Single source of truth for every plugin-sourced feature: MCP servers, LSP
 *  servers, skills, agents, commands. Do NOT scan `marketplaces/` subfolders
 *  yourself — different CLI versions lay them out differently (cache/ vs
 *  marketplaces/external_plugins/ vs marketplaces/plugins/mcp/), and this
 *  helper normalises over all of them by trusting `installPath`. */
export async function listEnabledInstalledPlugins(workspace?: { cwd?: string }, catalog?: PluginCatalog | PluginScan): Promise<InstalledPlugin[]> {
  const [installedMap, enabled] = await Promise.all([
    loadInstalledPluginsMap(workspace),
    loadEnabledPluginsMap(),
  ])

  if (workspace?.cwd) {
    for (const file of ['settings.json', 'settings.local.json']) {
      const overrides = await loadEnabledPluginsMap(path.join(workspace.cwd, '.claude', file))
      for (const [id, value] of overrides) {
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
    out.push({ name, marketplace, key, installPath: entry.installPath })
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
  return [
    path.join(os.homedir(), '.claude', 'settings.json'),
    installedPluginsFile(),
  ]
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
