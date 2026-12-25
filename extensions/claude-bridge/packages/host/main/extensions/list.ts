// The one list of what extends the agents on this host. It is made of the
// folders a chat reads, so it shows what a chat gets.
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { ExtensionItem, ExtensionKind, ExtensionList } from '@kamin/bridge-contracts/extension-item'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { bridgeHome, projectClaudeDir } from '../bridge-home'
import { scanAgents } from '../components/agents'
import { scanSkillRows } from '../components/skills'
import { switchedOff } from '../components/switched-off'
import { listEnabledInstalledPlugins, type InstalledPlugin } from '../plugins/enabled'
import { requirePluginList } from '../plugins/installed'
import { listPendingHookApprovals } from '../sync/hook-approvals'
import { connectorItems } from './connector-items'
import { agentEngines, notReported, reportedPlugin, type ServerReport } from './engines'
import { pluginItems } from './plugin-items'

/** The id and the origin of a part, by the `source` its row names. */
function originOf(kind: ExtensionKind, place: string, source: string, running: readonly InstalledPlugin[]): Pick<ExtensionItem, 'id' | 'from'> {
  if (source === 'user' || source === 'project')
    return { id: `${source === 'project' ? 'project/' : ''}${kind}/${place}`, from: source }
  const name = source.replace(/^plugin:/, '')
  const plugin = running.find((one) => one.name === name)?.key ?? name
  return { id: `plugin/${plugin}/${kind}/${place}`, from: `plugin:${plugin}` }
}

async function skillItems(cwd: string | null, running: readonly InstalledPlugin[]): Promise<ExtensionItem[]> {
  const rows = await scanSkillRows(cwd, { projectClaudeDir: cwd ? projectClaudeDir(cwd) : null, userDir: bridgeHome().root })
  const off = switchedOff()
  return rows.map(({ kind, place, item }) => {
    // A plugin that is one skill keeps it in its own folder, named by the version.
    const alone = running.some((plugin) => path.relative(plugin.installPath, path.dirname(item.path)) === '')
    const origin = originOf(kind, alone ? item.name : place, item.source, running)
    return {
      ...origin, kind, name: item.name, enabled: !off.has(origin.id),
      ...(item.description ? { description: item.description } : {}), ...(item.version ? { version: item.version } : {}),
      ...notReported(), problems: [],
    }
  })
}

async function agentItems(cwd: string | null, running: readonly InstalledPlugin[], server: ServerReport): Promise<ExtensionItem[]> {
  const off = switchedOff()
  return (await scanAgents(cwd, cwd ? [cwd] : [])).map(({ name, description, path: file, source }) => {
    const origin = originOf('agent', path.basename(file).replace(/\.md$/i, ''), source, running)
    return {
      ...origin, kind: 'agent', name, enabled: !off.has(origin.id), ...(description ? { description } : {}),
      ...(origin.from.startsWith('plugin:')
        ? agentEngines(reportedPlugin(server, origin.from.slice('plugin:'.length), true), name) : notReported()),
      problems: [],
    }
  })
}

/** Two parts of a plugin can lie in folders with one name: each keeps an id of its own. */
function withOwnIds(items: ExtensionItem[]): ExtensionItem[] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const before = seen.get(item.id) ?? 0
    seen.set(item.id, before + 1)
    return before ? { ...item, id: `${item.id}#${before + 1}` } : item
  })
}

export async function extensionList(cwd: string | null, servers: readonly ExternalMcpServerInfo[], server: ServerReport): Promise<ExtensionList> {
  const unreadable: ExtensionList['unreadable'] = []
  /** What cannot be read is named; the rest of the list stays. */
  const read = async <T>(kinds: ExtensionKind[], items: Promise<T[]>): Promise<T[]> => {
    try {
      return await items
    } catch (error) {
      unreadable.push({ kinds, error: error instanceof Error ? error.message : String(error) })
      return []
    }
  }
  const connectors = connectorItems(servers, cwd).map(({ item }) => item)
  const running = await read(['plugin'], requirePluginList().then(() => listEnabledInstalledPlugins({ cwd: cwd ?? undefined })))
  const parts = await Promise.all([
    read(['plugin'], listPendingHookApprovals().then((waiting) => pluginItems({ running, waiting, connectors, server }))),
    read(['skill', 'command'], skillItems(cwd, running)),
    read(['agent'], agentItems(cwd, running, server)),
  ])
  const items = withOwnIds([...parts.flat(), ...connectors])
  unreadable.sort((a, b) => a.kinds[0]!.localeCompare(b.kinds[0]!))
  const version = createHash('sha256').update(JSON.stringify([items, unreadable])).digest('hex').slice(0, 16)
  return { version, items, unreadable }
}
