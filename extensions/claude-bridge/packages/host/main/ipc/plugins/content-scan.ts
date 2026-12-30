import type { PluginContentCounts } from '@kamin/bridge-contracts/plugin-contents'
import { hookGroups, pluginMetadata } from './plugin-metadata'
export type { PluginContentCounts } from '@kamin/bridge-contracts/plugin-contents'
import path from 'path'
import fs from 'fs'
import { installedPluginRows } from '../../plugins/installed'
import { pluginSkillRefs } from '../../plugins/effective-manifest'
import { hasPluginManifest, marketplaceFiles, manifestFiles, type ManifestFiles } from '../../plugins/manifest-file'
import { readMarketplace } from '../../plugins/marketplace-file'
import { mayHaveIcon } from '../../catalog-icons/local'
import { readPluginJsonAsync } from '../../plugins/json-file'
import { skipComponentDirectory } from '../../sync/component-resources'
import { manifestPathRefs, safeResolve } from '../../sync/plugin-files'

/** Plugin content counts — .md files in commands/agents/skills + LSP count.
 *  Counts top-level only (matches Claude Code CLI's scan behaviour). If a
 *  "plugin" ships `.claude-plugin/marketplace.json` instead of plugin.json,
 *  it's a broken install — a marketplace packaged as a plugin. CLI ignores
 *  it, so we report 0. `declared`: the plugin's marketplace entry, or null when it has none. */
export async function countPluginContents(
  pluginDir: string,
  { marketplaceRoot, declared: entry, installed, manifests }: {
    manifests?: ManifestFiles
    installed?: object
    marketplaceRoot?: string
    declared?: { lspServers?: unknown } | null
  } = {},
): Promise<PluginContentCounts> {
  const counts: PluginContentCounts = { commands: 0, agents: 0, skills: 0, lspServers: 0, mcpServers: 0, hooks: 0 }
  if (!pluginDir || (!manifests && !await fs.promises.stat(pluginDir).catch(() => null))) {
    counts.lspServers = await countPluginLspServers(entry, '', undefined)
    return counts
  }
  try {
    // Detect "marketplace-as-plugin" mis-install: has marketplace.json but no
    // plugin.json. EXCEPT when this `pluginDir` actually IS the current
    // marketplace's own root — which happens a lot in the wild when a
    // monorepo marketplace uses `"source": "./"` for every plugin entry
    // (e.g. anthropic-agent-skills, several claude-plugins-official entries).
    // Those plugins legitimately share the marketplace root as their source
    // directory; they are NOT broken sub-marketplaces. Flagging them made
    // every such plugin claim "N sub-plugins" where N was the parent
    // marketplace's own plugin count.
    const isSameAsMarketplaceRoot = !!marketplaceRoot && path.resolve(pluginDir) === path.resolve(marketplaceRoot)
    manifests ??= await manifestFiles(pluginDir)
    if (!isSameAsMarketplaceRoot && manifests.marketplace && !manifests.hasManifest && !hasPluginManifest(pluginDir) && marketplaceFiles(pluginDir).length) {
      counts.isBrokenMarketplace = true
      // Enumerate the nested marketplace so the UI can show
      // "N sub-plugins · M installed" instead of a bare warning. Child
      // names are matched against `installed_plugins.json` under the
      // nested marketplace's own name — NOT our parent marketplace.
      const nested = readMarketplace(pluginDir)
      if (nested) counts.subPluginTotal = nested.plugins.length
      if (typeof nested?.name === 'string') {
        counts.nestedMarketplaceName = nested.name
        counts.subPluginInstalled = Object.keys(installed ?? installedPluginRows()).filter(id => id.endsWith(`@${nested.name}`)).length
      }
      return counts
    }

    // What the plugin runs, each file once: a folder and the manifest naming it are one place.
    const { manifest: m, primary, servers, hooks } = await pluginMetadata(pluginDir, manifests)
    const files = await pluginMarkdown(pluginDir, m)
    counts.commands = files.commands.size + namedEntries(m?.commands).length
    counts.agents = files.agents.size
    counts.skills = files.skills.size
    counts.mcpServers = servers.length
    for (const group of hookGroups(hooks)) counts.hooks += group.handlers.length
    counts.lspServers = await countPluginLspServers(entry, pluginDir, primary || typeof m?.lspServers === 'object' ? m?.lspServers : undefined, manifests)
  } catch (error) {
    console.warn(`[plugins] the contents of ${pluginDir} were not counted: ${(error as Error).message}`)
  }
  return counts
}

/** The markdown files of a plugin, each once. The counts on its card and the list behind them read the same places. */
export async function pluginMarkdown(pluginDir: string, m: any, artwork?: Set<string>): Promise<Record<'commands' | 'agents' | 'skills', Set<string>>> {
  const declared = (field: unknown, folder: string): string[] => field === undefined ? [folder] : manifestPathRefs(field)
  const markdown = (name: string) => name.endsWith('.md')
  const skillRefs = await pluginSkillRefs(pluginDir, m ?? {})
  const [commands, agents, skills, flat] = await Promise.all([
    filesOf(pluginDir, declared(m?.commands, 'commands'), markdown),
    filesOf(pluginDir, declared(m?.agents, 'agents'), markdown),
    filesOf(pluginDir, skillRefs, name => name.toLowerCase() === 'skill.md', true, artwork),
    // An older layout: `skills/<name>.md`.
    skillRefs.includes('skills') ? filesOf(pluginDir, ['skills'], name => markdown(name) && !/^(?:readme|skill)\.md$/i.test(name), false) : [],
  ])
  return { commands, agents, skills: new Set([...skills, ...flat]) }
}

/** The files under `refs` that `accept` takes, by their path; `deep`: also in the
 *  folders below. A plugin can have hundreds of folders, so nothing waits for the disk. */
async function filesOf(root: string, refs: string[], accept: (name: string) => boolean, deep = true, artwork?: Set<string>): Promise<Set<string>> {
  const files = new Set<string>()
  const walk = async (dir: string): Promise<void> => {
    const below: Promise<void>[] = []
    const entries = await fs.promises.readdir(dir, { withFileTypes: true })
    if (artwork && mayHaveIcon(entries)) artwork.add(dir)
    for (const entry of entries) {
      if (entry.isDirectory()) { if (deep && !skipComponentDirectory(entry.name)) below.push(walk(path.join(dir, entry.name))) }
      else if (entry.isFile() && accept(entry.name)) files.add(path.join(dir, entry.name))
    }
    await Promise.all(below)
  }
  for (const ref of refs) {
    const place = safeResolve(root, ref)
    const stat = place ? await fs.promises.stat(place).catch(() => undefined) : undefined
    if (stat?.isDirectory()) await walk(place!)
    else if (stat?.isFile()) {
      files.add(place!)
      artwork?.add(path.dirname(place!))
    }
  }
  return files
}

/** Commands named in the manifest itself: `{ name: { source | content } }`. */
export function namedEntries(field: unknown): [string, { description?: unknown } | null][] {
  return [field].flat().flatMap((item) => (item && typeof item === 'object' ? Object.entries(item) : []))
}

/** LSP server count — .lsp.json / plugin.json:lspServers / marketplace fallback. */
async function countPluginLspServers(entry: { lspServers?: unknown } | null | undefined, pluginDir: string, spec: unknown, files?: ManifestFiles): Promise<number> {
  if (pluginDir) {
    const lspJson = path.join(pluginDir, '.lsp.json')
    const data = files?.possible('.lsp.json') && await readPluginJsonAsync(lspJson)
    if (data && typeof data === 'object' && !Array.isArray(data)) return Object.keys(data).length
    if (Array.isArray(spec)) return spec.length
    if (spec && typeof spec === 'object') return Object.keys(spec).length
    if (typeof spec === 'string') {
      const lsp = await readPluginJsonAsync(path.isAbsolute(spec) ? spec : path.join(pluginDir, spec))
      if (lsp && typeof lsp === 'object' && !Array.isArray(lsp)) return Object.keys(lsp).length
    }
  }
  const declared = entry?.lspServers
  if (Array.isArray(declared)) return declared.length
  return declared && typeof declared === 'object' ? Object.keys(declared).length : 0
}
