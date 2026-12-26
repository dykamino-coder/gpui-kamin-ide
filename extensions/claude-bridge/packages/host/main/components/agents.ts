// The subagents the CLI can run: the projects', the person's and those of the
// enabled plugins.
import path from 'node:path'
import type { AgentInfo } from '@kamin/bridge-contracts/agent-info'
import { bridgeHome, projectClaudeDir } from '../bridge-home'
import { readCatalogText } from '../ipc/catalog-read'
import { firstBodyLine } from '../frontmatter'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins, type InstalledPlugin } from '../plugins/enabled'
import { requirePluginList } from '../plugins/installed'
import { declarations, declaredEntries, declaredPaths, entryText, stated } from './declared'
import { frontmatterFields } from '../frontmatter'
import { present } from './declared'
import { markdownFiles } from './folders'
import { switchedOff } from './switched-off'

/** `named`: the manifest's name for it wins over the front matter. */
function parseAgent(file: string, source: string, content: string, named?: string): AgentInfo {
  const fields = frontmatterFields(content)
  const fileName = path.basename(file)
  return present({
    name: named ?? fields.text('name') ?? fileName.replace(/\.md$/i, ''),
    fileName,
    description: fields.text('description') || fields.text('when-to-use', 'when_to_use') || firstBodyLine(content, ''),
    model: fields.text('model') ?? null,
    tools: fields.list('tools') ?? [],
    path: file,
    source,
    color: fields.text('color'),
    effort: fields.count('effort') ?? fields.text('effort'),
    maxTurns: fields.count('maxTurns', 'max-turns'),
    disallowedTools: fields.list('disallowedTools', 'disallowed-tools'),
    memory: fields.text('memory'),
    isolation: fields.text('isolation'),
    background: fields.flag('background'),
    skills: fields.list('skills'),
  })
}

async function readAgents(files: Iterable<string>, source: string): Promise<AgentInfo[]> {
  const rows = await Promise.all(
    [...files].map(async (file) => {
      const content = await readCatalogText(file)
      return content === null ? null : parseAgent(file, source, content)
    }),
  )
  return rows.filter((row) => row !== null)
}

const agentsIn = async (dir: string, source: string) => readAgents(await markdownFiles(dir), source)

/** Agents named in the manifest replace the plugin's own folder of them. */
async function pluginAgents({ name, marketplace, installPath: root }: InstalledPlugin): Promise<AgentInfo[]> {
  const { agents: field } = await readEffectivePluginManifest(root, name, marketplace)
  const source = `plugin:${name}`
  if (field === undefined) return agentsIn(path.join(root, 'agents'), source)
  const items = declarations(field)
  const files = new Set<string>()
  for (const { path: at, folder } of await declaredPaths(root, items))
    for (const file of folder ? await markdownFiles(at) : [at]) files.add(file)
  const rows = await readAgents(files, source)
  for (const entry of declaredEntries(root, items)) {
    const content = await entryText(entry)
    if (content === null) continue
    const row = parseAgent(entry.source ?? path.join(root, `${entry.name}.md`), source, content, entry.name)
    rows.push({ ...row, ...stated(entry.meta, { description: 'description', model: 'model', color: 'color' }) })
  }
  return rows
}

/** Its place in the id of an extension. */
export const agentPlace = ({ path: file }: Pick<AgentInfo, 'path'>): string => path.basename(file).replace(/\.md$/i, '')

/** Every agent there is, also the person's that are off. */
export async function scanAgentRows(cwd: string | null, projects: Iterable<string>): Promise<AgentInfo[]> {
  await requirePluginList()
  const [project, user, plugins] = await Promise.all([
    Promise.all([...projects].map((folder) => {
      const dir = projectClaudeDir(folder)
      return dir ? agentsIn(path.join(dir, 'agents'), 'project') : []
    })),
    agentsIn(bridgeHome().agents, 'user'),
    listEnabledInstalledPlugins({ cwd: cwd ?? undefined }).then((installed) => Promise.all(installed.map(pluginAgents))),
  ])
  return [...project.flat(), ...user, ...plugins.flat()]
}

/** Those a chat can use. */
export async function scanAgents(cwd: string | null, projects: Iterable<string>): Promise<AgentInfo[]> {
  const off = switchedOff()
  return (await scanAgentRows(cwd, projects)).filter((agent) => agent.source !== 'user' || !off.has(`agent/${agentPlace(agent)}`))
}
