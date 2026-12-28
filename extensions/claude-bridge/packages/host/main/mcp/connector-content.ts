// The resources and prompts of the connectors: by the connector that has them,
// or by the name the chats' catalog publishes them under (./content-catalog.ts).
import { publishedPrompt, publishedResource } from './content-catalog'
import type { McpServerState } from './transports/context'

type Servers = ReadonlyMap<string, McpServerState>
type Request = (id: string, method: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>

export class ConnectorContent {
  constructor(private readonly servers: Servers, private readonly request: Request) {}

  async readPublished(servers: Servers, uri: string, templateServerId?: string, signal?: AbortSignal): Promise<unknown> {
    if (templateServerId && servers.has(templateServerId)) return this.readResource(templateServerId, uri, signal)
    const item = templateServerId ? undefined : publishedResource(servers, uri)
    if (!item) throw new Error(`External MCP resource not found: ${uri}`)
    return this.readResource(item.serverId, item.rawUri, signal)
  }

  async publishedPrompt(servers: Servers, name: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const item = publishedPrompt(servers, name)
    if (!item) throw new Error(`External MCP prompt not found: ${name}`)
    return this.getPromptContent(item.serverId, item.rawName, args, signal)
  }

  private async catalogRequest(id: string, method: string, params: Record<string, unknown>, signal?: AbortSignal) {
    if (this.servers.get(id)?.status !== 'connected') throw new Error('Server not connected')
    return this.request(id, method, params, signal)
  }

  readResource(id: string, uri: string, signal?: AbortSignal): Promise<unknown> {
    return this.catalogRequest(id, 'resources/read', { uri }, signal)
  }

  getPromptContent(id: string, name: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return this.catalogRequest(id, 'prompts/get', { name, ...(args ? { arguments: args } : {}) }, signal)
  }
}
