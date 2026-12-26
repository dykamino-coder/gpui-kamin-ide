import path from 'node:path'
import type { ExtensionItem, ExtensionProblem } from '@kamin/bridge-contracts/extension-item'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { notReported } from './engines'

const pluginOf = (server: ExternalMcpServerInfo): string | undefined =>
  server.pluginName && (server.marketplace ? `${server.pluginName}@${server.marketplace}` : server.pluginName)

/** Its id and where it is from. */
function placeOf(server: ExternalMcpServerInfo): Pick<ExtensionItem, 'id' | 'name' | 'from'> {
  const plugin = pluginOf(server)
  const name = (plugin && server.pluginServerName) || server.name
  if (plugin) return { id: `plugin/${plugin}/connector/${name}`, name, from: `plugin:${plugin}` }
  return server.projectRoot
    ? { id: `project/connector/${name}`, name, from: 'project' }
    : { id: `connector/${name}`, name, from: 'user' }
}

function problemsOf(server: ExternalMcpServerInfo): ExtensionProblem[] {
  if (server.consent?.given === false)
    return [{ code: 'consent', text: 'The project brought it, and nobody has allowed it to start.', fix: 'Turn it on.' }]
  if (!server.enabled) return []
  const failure = server.revisionRefusal?.message || server.start?.reason || server.error
  return [
    ...(server.status === 'error' ? [{ code: 'failed' as const, text: failure || 'It did not start.' }] : []),
    ...(server.warning ? [{ code: 'incomplete' as const, text: server.warning }] : []),
  ]
}

/** A project's connector is seen in the folders inside that project. */
function seenIn(cwd: string | null, root: string | undefined): boolean {
  if (!root) return true
  const inside = cwd === null ? '..' : path.relative(root, cwd)
  return inside !== '..' && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside)
}

export interface ConnectorItem {
  item: ExtensionItem
  /** The manager's id: it lasts until the host stops. */
  server: string
}

/** The connectors a chat in this folder can have, on or off. */
export function connectorItems(servers: readonly ExternalMcpServerInfo[], cwd: string | null): ConnectorItem[] {
  const found = new Map<string, ConnectorItem>()
  // Of two with one name in nested projects the inner one is used.
  const nearest = servers.filter((server) => seenIn(cwd, server.projectRoot))
    .sort((a, b) => (b.projectRoot?.length ?? 0) - (a.projectRoot?.length ?? 0))
  for (const server of nearest) {
    const place = placeOf(server)
    if (found.has(place.id)) continue
    found.set(place.id, {
      server: server.id,
      item: {
        ...place, kind: 'connector', enabled: server.enabled,
        ...(server.description ? { description: server.description } : {}),
        state: server.onDemand ? 'on-demand' : server.status,
        ...(server.tools.length ? { tools: server.tools } : {}),
        ...notReported(), problems: problemsOf(server),
      },
    })
  }
  return [...found.values()]
}
