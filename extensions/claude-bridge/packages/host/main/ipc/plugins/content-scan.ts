import type { PluginContentCounts, PluginContents as PluginContentList } from '@kamin/bridge-contracts/plugin-contents'
import { hookGroups, hookSummary, pluginMetadata } from './plugin-metadata'
export type { PluginContentCounts, PluginContents as PluginContentList } from '@kamin/bridge-contracts/plugin-contents'
import path from 'path'
import fs from 'fs'
import { frontmatterFields } from '../../frontmatter'
import { installedPluginRows } from '../../plugins/installed'
import { pluginSkillRefs } from '../../plugins/effective-manifest'
import { hasPluginManifest, marketplaceFiles } from '../../plugins/manifest-file'
import { readMarketplace } from '../../plugins/marketplace-file'
import { readPluginJson } from '../../plugins/json-file'
import { manifestPathRefs, safeResolve } from '../../sync/plugin-files'

/** Plugin content counts — .md files in commands/agents/skills + LSP count.
 *  Counts top-level only (matches Claude Code CLI's scan behaviour). If a
 *  "plugin" ships `.claude-plugin/marketplace.json` instead of plugin.json,
 *  it's a broken install — a marketplace packaged as a plugin. CLI ignores
 *  it, so we report 0. `declared`: the plugin's marketplace entry, or null when it has none. */
export async function countPluginContents(
  pluginDir: string,
  { marketplaceRoot, declared: entry }: { marketplaceRoot?: string; declared?: { lspServers?: unknown } | null } = {},
): Promise<PluginContentCounts> {
  const counts: PluginContentCounts = { commands: 0, agents: 0, skills: 0, lspServers: 0, mcpServers: 0, hooks: 0 }
  if (!pluginDir || !fs.existsSync(pluginDir)) {
    counts.lspServers = countPluginLspServers(entry, '', undefined)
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
    const hasPluginJson = hasPluginManifest(pluginDir)
    const hasMarketplaceJson = marketplaceFiles(pluginDir).length > 0
    if (!hasPluginJson && hasMarketplaceJson && !isSameAsMarketplaceRoot) {
      counts.isBrokenMarketplace = true
      // Enumerate the nested marketplace so the UI can show
      // "N sub-plugins · M installed" instead of a bare warning. Child
      // names are matched against `installed_plugins.json` under the
      // nested marketplace's own name — NOT our parent marketplace.
      const nested = readMarketplace(pluginDir)
      if (nested) counts.subPluginTotal = nested.plugins.length
      if (typeof nested?.name === 'string') {
        counts.nestedMarketplaceName = nested.name
        counts.subPluginInstalled = Object.keys(installedPluginRows()).filter(id => id.endsWith(`@${nested.name}`)).length
      }
      return counts
    }

    // What the plugin runs, each file once: a folder and the manifest naming it are one place.
    const { manifest: m, primary, servers, hooks } = pluginMetadata(pluginDir)
    const declared = (field: unknown, folder: string): string[] => field === undefined ? [folder] : manifestPathRefs(field)
    const markdown = (name: string) => name.endsWith('.md')
    counts.commands = (await filesOf(pluginDir, declared(m?.commands, 'commands'), markdown)).size + namedEntries(m?.commands)
    counts.agents = (await filesOf(pluginDir, declared(m?.agents, 'agents'), markdown)).size
    const skillRefs = pluginSkillRefs(pluginDir, m ?? {})
    counts.skills = (await filesOf(pluginDir, skillRefs, name => name.toLowerCase() === 'skill.md')).size
    // An older layout: `skills/<name>.md`.
    if (skillRefs.includes('skills')) {
      counts.skills += (await filesOf(pluginDir, ['skills'], name => markdown(name) && !/^(?:readme|skill)\.md$/i.test(name), false)).size
    }
    counts.mcpServers = servers.length
    for (const group of hookGroups(hooks)) counts.hooks += group.handlers.length
    counts.lspServers = countPluginLspServers(entry, pluginDir, primary || typeof m?.lspServers === 'object' ? m?.lspServers : undefined)
  } catch (error) {
    console.warn(`[plugins] the contents of ${pluginDir} were not counted: ${(error as Error).message}`)
  }
  return counts
}

/** The files under `refs` that `accept` takes, by their path; `deep`: also in the
 *  folders below. A plugin can have hundreds of folders, so nothing waits for the disk. */
async function filesOf(root: string, refs: string[], accept: (name: string) => boolean, deep = true): Promise<Set<string>> {
  const files = new Set<string>()
  const walk = async (dir: string): Promise<void> => {
    const below: Promise<void>[] = []
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) { if (deep) below.push(walk(path.join(dir, entry.name))) }
      else if (entry.isFile() && accept(entry.name)) files.add(path.join(dir, entry.name))
    }
    await Promise.all(below)
  }
  for (const ref of refs) {
    const place = safeResolve(root, ref)
    const stat = place ? fs.statSync(place, { throwIfNoEntry: false }) : undefined
    if (stat?.isDirectory()) await walk(place!)
    else if (stat?.isFile()) files.add(place!)
  }
  return files
}

/** Commands named in the manifest itself: `{ name: { source | content } }`. */
function namedEntries(field: unknown): number {
  return [field].flat().reduce((sum: number, item) => sum + (item && typeof item === 'object' ? Object.keys(item).length : 0), 0)
}

/** LSP server count — .lsp.json / plugin.json:lspServers / marketplace fallback. */
function countPluginLspServers(entry: { lspServers?: unknown } | null | undefined, pluginDir: string, spec: unknown): number {
  if (pluginDir && fs.existsSync(pluginDir)) {
    const lspJson = path.join(pluginDir, '.lsp.json')
    const data = readPluginJson(lspJson)
    if (data && typeof data === 'object' && !Array.isArray(data)) return Object.keys(data).length
    if (Array.isArray(spec)) return spec.length
    if (spec && typeof spec === 'object') return Object.keys(spec).length
    if (typeof spec === 'string') {
      const lsp = readPluginJson(path.isAbsolute(spec) ? spec : path.join(pluginDir, spec))
      if (lsp && typeof lsp === 'object' && !Array.isArray(lsp)) return Object.keys(lsp).length
    }
  }
  const declared = entry?.lspServers
  if (Array.isArray(declared)) return declared.length
  return declared && typeof declared === 'object' ? Object.keys(declared).length : 0
}

/** List the names of skills/agents/commands shipped by a plugin directory.
 *  Powers the marketplace browser's "preview" expander — users see WHAT
 *  they're getting before clicking Install, not just opaque counts.
 *  Reads frontmatter `description:` field as a one-line summary; falls
 *  back to filename if no frontmatter present. Bounded to 50 items per
 *  bucket to keep IPC payloads small on huge marketplaces (some ship
 *  100+ skills). */
export function listPluginContents(pluginDir: string): PluginContentList {
  const out: PluginContentList = { skills: [], agents: [], commands: [], mcpServers: [], hooks: [] }
  if (!pluginDir || !fs.existsSync(pluginDir)) return out

  function readDescription(filePath: string): string | undefined {
    try {
      // Cap read at 16KB — frontmatter + a small body cushion. Block
      // scalars (`description: |` followed by indented lines) need
      // enough bytes to capture the closing `---` marker, so 8KB cut
      // it off on long-form skill descriptions.
      const buf = Buffer.allocUnsafe(16_384)
      const fd = fs.openSync(filePath, 'r')
      let n: number
      try {
        n = fs.readSync(fd, buf, 0, buf.length, 0)
      } finally {
        fs.closeSync(fd)
      }
      const head = buf.toString('utf8', 0, n)
      const text = frontmatterFields(head).text('description')
      return text?.replace(/\s+/g, ' ').trim().slice(0, 200)
    } catch { return undefined }
  }

  function listMd(dir: string, cap: number): { name: string; description?: string }[] {
    if (!fs.existsSync(dir)) return []
    const acc: { name: string; description?: string }[] = []
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (acc.length >= cap) break
        if (e.isFile() && e.name.endsWith('.md')) {
          acc.push({ name: e.name.replace(/\.md$/, ''), description: readDescription(path.join(dir, e.name)) })
        }
      }
    } catch { /* permission etc. */ }
    return acc
  }

  out.commands = listMd(path.join(pluginDir, 'commands'), 50)
  out.agents = listMd(path.join(pluginDir, 'agents'), 50)

  // Skills layouts in the wild:
  //   1. `<pluginDir>/SKILL.md` — single root skill
  //   2. `<pluginDir>/skills/<name>/SKILL.md` — Anthropic-canonical
  //   3. `<pluginDir>/skills/<name>.md` — flat layout (Axiom etc.)
  if (fs.existsSync(path.join(pluginDir, 'SKILL.md'))) {
    out.skills.push({
      name: path.basename(pluginDir),
      description: readDescription(path.join(pluginDir, 'SKILL.md')),
    })
  }
  const skillsDir = path.join(pluginDir, 'skills')
  if (fs.existsSync(skillsDir)) {
    try {
      for (const e of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (out.skills.length >= 50) break
        if (e.isDirectory()) {
          const skillMd = path.join(skillsDir, e.name, 'SKILL.md')
          if (fs.existsSync(skillMd)) {
            out.skills.push({ name: e.name, description: readDescription(skillMd) })
          }
        } else if (e.isFile() && e.name.endsWith('.md') && e.name.toUpperCase() !== 'README.MD') {
          out.skills.push({
            name: e.name.replace(/\.md$/i, ''),
            description: readDescription(path.join(skillsDir, e.name)),
          })
        }
      }
    } catch { /* permission etc. */ }
  }

  const { servers, hooks } = pluginMetadata(pluginDir)
  out.mcpServers = servers.slice(0, 50)
  for (const { event, matcher, handlers } of hookGroups(hooks)) {
    for (const handler of handlers) out.hooks.push({ event, matcher, ...hookSummary(handler) })
  }

  return out
}
