import type { PluginContentItem, PluginContents } from '@kamin/bridge-contracts/plugin-contents'
import fs from 'node:fs'
import path from 'node:path'
import { frontmatterFields } from '../../frontmatter'
import { readCatalogText } from '../catalog-read'
import { namedEntries, pluginMarkdown } from './content-scan'
import { hookGroups, hookSummary, pluginMetadata } from './plugin-metadata'

const oneLine = (text: unknown): string | undefined =>
  typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 200) : undefined

/** A file is known by its own name, a `SKILL.md` by its folder's. One that cannot be read is listed without a description. */
async function item(file: string): Promise<PluginContentItem> {
  const base = path.basename(file)
  const name = base.toLowerCase() === 'skill.md' ? path.basename(path.dirname(file)) : base.replace(/\.md$/i, '')
  const text = await readCatalogText(file).catch(() => null)
  return { name, description: text === null ? undefined : oneLine(frontmatterFields(text).text('description')) }
}

const byName = (a: PluginContentItem, b: PluginContentItem): number => a.name.localeCompare(b.name)
const items = async (files: Set<string>): Promise<PluginContentItem[]> => (await Promise.all([...files].map(item))).sort(byName)

/** Everything a plugin directory provides, by name: what a person gets with its install. */
export async function listPluginContents(pluginDir: string): Promise<PluginContents> {
  if (!pluginDir || !fs.existsSync(pluginDir)) return { skills: [], agents: [], commands: [], mcpServers: [], hooks: [] }
  const { manifest, servers, hooks } = pluginMetadata(pluginDir)
  const files = await pluginMarkdown(pluginDir, manifest)
  const [skills, agents, commands] = await Promise.all([items(files.skills), items(files.agents), items(files.commands)])
  const named = namedEntries(manifest?.commands).map(([name, entry]) => ({ name, description: oneLine(entry?.description) }))
  return {
    skills,
    agents,
    commands: [...commands, ...named].sort(byName),
    mcpServers: servers,
    hooks: [...hookGroups(hooks)].flatMap(({ event, matcher, handlers }) =>
      handlers.map((handler) => ({ event, matcher, ...hookSummary(handler) }))),
  }
}
