import { createHash } from 'node:crypto'
import type { McpServerState } from './transports/context'

type CatalogState = Pick<McpServerState, 'status' | 'config' | 'resources' | 'resourceTemplates' | 'prompts'>
type Servers = ReadonlyMap<string, CatalogState>

export interface ExternalContentCatalog {
  resources: Array<{ uri: string; name: string; description?: string; mimeType?: string; serverId: string; rawUri: string }>
  resourceTemplates: Array<{ uriTemplate: string; name: string; description?: string; mimeType?: string; serverId: string; rawUriTemplate: string }>
  prompts: Array<{ name: string; description?: string; arguments?: unknown[]; serverId: string; rawName: string }>
}

function toolScopePart(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'server'
}

function contentScope(config: CatalogState['config']): string {
  return config.sourceType === 'plugin' && config.pluginName
    ? `plugin_${toolScopePart(config.pluginName)}_${toolScopePart(config.pluginServerName ?? config.name)}`
    : toolScopePart(config.name)
}

/** `shared`: the names that more than one connector of the chat's view has. */
export function exposedToolName(state: Pick<McpServerState, 'config'>, raw: string, shared?: ReadonlySet<string>): string {
  const name = primaryToolName(state, raw)
  if (!shared?.has(name) && !/^connector_.*_[a-f0-9]{10}__/.test(name)) return name
  const scope = contentScope(state.config).replace(/_+/g, '_').slice(0, 16)
  const key = createHash('sha256').update(state.config.name).digest('hex').slice(0, 10)
  return `connector_${scope}_${key}__${name}`
}

export function primaryToolName(state: Pick<CatalogState, 'config'>, raw: string): string {
  const { config } = state
  return config.sourceType === 'plugin' && config.pluginName ? contentScope(config) + '__' + raw : raw
}

function resourceUri(serverId: string, raw: string): string {
  return `bridge-mcp://resource/${encodeURIComponent(serverId)}/${Buffer.from(raw).toString('base64url')}`
}

export function contentCatalog(servers: Servers): ExternalContentCatalog {
  const resources: ExternalContentCatalog['resources'] = []
  const resourceTemplates: ExternalContentCatalog['resourceTemplates'] = []
  const prompts: ExternalContentCatalog['prompts'] = []
  for (const [serverId, state] of servers) {
    if (state.status !== 'connected') continue
    const scope = contentScope(state.config)
    for (const resource of state.resources) {
      resources.push({
        uri: resourceUri(serverId, resource.uri),
        name: `${scope}: ${resource.name}`,
        description: resource.description,
        mimeType: resource.mimeType,
        serverId,
        rawUri: resource.uri,
      })
    }
    for (const template of state.resourceTemplates) {
      resourceTemplates.push({
        // Keep the upstream URI template intact so the MCP client can expand
        // RFC 6570 expressions. Reads carry serverId back through the bridge,
        // avoiding any need to reverse or re-encode the expansion.
        uriTemplate: template.uriTemplate,
        name: `${scope}: ${template.name}`,
        description: template.description,
        mimeType: template.mimeType,
        serverId,
        rawUriTemplate: template.uriTemplate,
      })
    }
    for (const prompt of state.prompts) {
      prompts.push({
        name: `${scope}__${prompt.name}`,
        description: prompt.description,
        arguments: prompt.arguments,
        serverId,
        rawName: prompt.name,
      })
    }
  }
  return { resources, resourceTemplates, prompts }
}

// Reverse only the canonical URI we published, then check current membership.
// This avoids encoding every resource on every read or retaining a stale index.
export function publishedResource(servers: Servers, uri: string) {
  const prefix = 'bridge-mcp://resource/'
  if (!uri.startsWith(prefix)) return
  const at = uri.indexOf('/', prefix.length)
  if (at < 0) return
  let serverId: string
  try { serverId = decodeURIComponent(uri.slice(prefix.length, at)) } catch { return }
  const state = servers.get(serverId)
  if (state?.status !== 'connected') return
  const rawUri = Buffer.from(uri.slice(at + 1), 'base64url').toString()
  if (resourceUri(serverId, rawUri) !== uri || !state.resources.some(item => item.uri === rawUri)) return
  return { serverId, rawUri }
}

export function publishedPrompt(servers: Servers, name: string) {
  for (const [serverId, state] of servers) {
    if (state.status !== 'connected') continue
    const prefix = contentScope(state.config) + '__'
    if (!name.startsWith(prefix)) continue
    const rawName = name.slice(prefix.length)
    if (state.prompts.some(item => item.name === rawName)) return { serverId, rawName }
  }
}
