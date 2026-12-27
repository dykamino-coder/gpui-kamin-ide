// Saves a connector of the person's own.
import type { ExternalMcpServerConfig } from '@kamin/bridge-contracts/types'
import type { McpServerManager } from '../mcp/manager'
import { isOwnConnector } from '../mcp/own-connectors'
import { refuseTaken } from './own-components'

type Given = Omit<ExternalMcpServerConfig, 'id' | 'enabled'>
/** All that says how a connector starts: what the new one does not name is gone. */
const BLANK = { url: undefined, headers: undefined, command: undefined, args: undefined, env: undefined, workingDirectory: undefined, oauth: undefined, description: undefined }

/** Saves it and waits for its first start. Answers its name. */
export async function saveConnector(
  connectors: Pick<McpServerManager, 'getServers' | 'addServer' | 'updateServer' | 'testServer'>, given: Given, replace: boolean,
): Promise<string> {
  const name = typeof given.name === 'string' ? given.name.trim() : ''
  if (!name || !(given.type === 'stdio' ? given.command : given.url)) throw new Error('A connector needs a name and a command or an address.')
  const { type, url, headers, command, args, env, workingDirectory, oauth, description } = given
  const config = { ...BLANK, name, type, url, headers, command, args, env, workingDirectory, oauth, description } as Given
  const before = connectors.getServers().find((server) => server.name === name && isOwnConnector(server))
  if (before && !replace) refuseTaken(`connector/${name}`)
  const saved = await (before ? connectors.updateServer(before.id, config) : connectors.addServer({ ...config, enabled: true }))
  if (!saved) throw new Error(`The connector ${name} was not saved.`)
  if (saved.enabled) await connectors.testServer(saved.id)
  return name
}
