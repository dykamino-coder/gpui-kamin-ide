// The one list of what extends the agents on this host. It is made of the
// folders a chat reads, so it shows what a chat gets.
import { createHash } from 'node:crypto'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { AgentInfo } from '@kamin/bridge-contracts/agent-info'
import type { ExtensionItem, ExtensionKind, ExtensionList } from '@kamin/bridge-contracts/extension-item'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { bridgeHome, projectClaudeDir } from '../bridge-home'
import { agentPlace, scanAgentRows } from '../components/agents'
import { scanSkillRows, type SkillRow } from '../components/skills'
import { switchedOff } from '../components/switched-off'
import { listEnabledInstalledPlugins, type InstalledPlugin } from '../plugins/enabled'
import { requirePluginList } from '../plugins/installed'
import { listPendingHookApprovals, type PendingPluginHookApproval } from '../sync/hook-approvals'
import { connectorItems } from './connector-items'
import { agentEngines, notReported, reportedPlugin, type ServerReport } from './engines'
import { pluginItems, readPluginFiles, type PluginFiles } from './plugin-items'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** What the folders say. Reading them is the long part of a list, and a connector
 *  that starts or stops changes nothing in them. */
export interface ExtensionFiles {
  cwd: string | null
  /** The plugins a chat in the folder uses. */
  running: readonly InstalledPlugin[]
  waiting: readonly PendingPluginHookApproval[]
  plugins: readonly PluginFiles[]
  skills: readonly SkillRow[]
  agents: readonly AgentInfo[]
  off: ReadonlySet<string>
  unreadable: ExtensionList['unreadable']
}

export async function readExtensionFiles(cwd: string | null): Promise<ExtensionFiles> {
  const unreadable: ExtensionList['unreadable'] = []
  /** What cannot be read is named; the rest of the list stays. */
  const read = async <T>(kinds: ExtensionKind[], rows: Promise<readonly T[]>): Promise<readonly T[]> => {
    try {
      return await rows
    } catch (error) {
      unreadable.push({ kinds, error: errorText(error) })
      return []
    }
  }
  const running = await read(['plugin'], requirePluginList().then(() => listEnabledInstalledPlugins({ cwd: cwd ?? undefined })))
  await nextTurn() // the plugins' own list was just read at once
  const [[own], skills, agents] = await Promise.all([
    read(['plugin'], Promise.all([listPendingHookApprovals(), readPluginFiles()]).then(([waiting, plugins]) => [{ waiting, plugins }])),
    read(['skill', 'command'], scanSkillRows(cwd, { projectClaudeDir: cwd ? projectClaudeDir(cwd) : null, userDir: bridgeHome().root })),
    read(['agent'], scanAgentRows(cwd, cwd ? [cwd] : [])),
  ])
  unreadable.sort((a, b) => a.kinds[0]!.localeCompare(b.kinds[0]!))
  return { cwd, running, waiting: own?.waiting ?? [], plugins: own?.plugins ?? [], skills, agents, off: switchedOff(), unreadable }
}

/** The id and the origin of a part, by the `source` its row names. */
function originOf(kind: ExtensionKind, place: string, source: string, running: readonly InstalledPlugin[]): Pick<ExtensionItem, 'id' | 'from'> {
  if (source === 'user' || source === 'project')
    return { id: `${source === 'project' ? 'project/' : ''}${kind}/${place}`, from: source }
  const name = source.replace(/^plugin:/, '')
  const plugin = running.find((one) => one.name === name)?.key ?? name
  return { id: `plugin/${plugin}/${kind}/${place}`, from: `plugin:${plugin}` }
}

function skillItems({ skills, running, off }: ExtensionFiles): ExtensionItem[] {
  const roots = new Set(running.map((plugin) => path.resolve(plugin.installPath)))
  return skills.map(({ kind, place, item }) => {
    // A plugin that is one skill keeps it in its own folder, named by the version.
    const alone = roots.has(path.resolve(path.dirname(item.path)))
    const origin = originOf(kind, alone ? item.name : place, item.source, running)
    return {
      ...origin, kind, name: item.name, enabled: !off.has(origin.id),
      ...(item.description ? { description: item.description } : {}), ...(item.version ? { version: item.version } : {}),
      ...notReported(), problems: [],
    }
  })
}

const agentItems = ({ agents, running, off }: ExtensionFiles, server: ServerReport): ExtensionItem[] =>
  agents.map((agent) => {
    const { name, description, source } = agent
    const origin = originOf('agent', agentPlace(agent), source, running)
    return {
      ...origin, kind: 'agent', name, enabled: !off.has(origin.id), ...(description ? { description } : {}),
      ...(origin.from.startsWith('plugin:')
        ? agentEngines(reportedPlugin(server, origin.from.slice('plugin:'.length), true), name) : notReported()),
      problems: [],
    }
  })

/** Two parts of a plugin can lie in folders with one name: each keeps an id of its own. */
function withOwnIds(items: ExtensionItem[]): ExtensionItem[] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const before = seen.get(item.id) ?? 0
    seen.set(item.id, before + 1)
    return before ? { ...item, id: `${item.id}#${before + 1}` } : item
  })
}

export function extensionList(files: ExtensionFiles, servers: readonly ExternalMcpServerInfo[], server: ServerReport): ExtensionList {
  const { running, waiting, plugins, unreadable } = files
  const connectors = connectorItems(servers, files.cwd).map(({ item }) => item)
  const items = withOwnIds([
    ...pluginItems(plugins, { running, waiting, connectors, server }), ...skillItems(files), ...agentItems(files, server), ...connectors,
  ])
  const version = createHash('sha256').update(JSON.stringify([items, unreadable])).digest('hex').slice(0, 16)
  return { version, items, unreadable }
}
