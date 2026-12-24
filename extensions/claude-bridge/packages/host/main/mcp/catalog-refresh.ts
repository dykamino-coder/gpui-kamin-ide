// What a connector offers besides a connection: its tools, resources and
// prompts. They are read when it connects (its tools: by the transport) and
// again when it says a list has changed.
import type { McpPromptInfo, McpResourceInfo, McpResourceTemplateInfo } from '../../shared/types'
import { collectMcpList } from './pagination'
import type { McpServerState } from './transports/context'
import { isUnknownMethod } from './transports/rpc-error'

export type Catalog = 'tools' | 'resources' | 'prompts'

export interface CatalogCtx {
  notifyChanged: () => void
  rpcRequest: (id: string, method: string, params: Record<string, unknown>) => Promise<unknown>
}

type Item = Record<string, any>

/** Each refresh of a list starts a new read; only the newest may apply. */
const generations = new WeakMap<McpServerState, Record<Catalog, number>>()
/** Reads that failed, by catalog; shown as the server's error until one succeeds. */
const failures = new WeakMap<McpServerState, Map<Catalog, string>>()

function begin(state: McpServerState, kind: Catalog): () => boolean {
  const counts = generations.get(state) ?? { tools: 0, resources: 0, prompts: 0 }
  generations.set(state, counts)
  const own = ++counts[kind]
  return () => counts[kind] === own
}

const describe = (failed: Map<Catalog, string>): string | undefined => failed.size
  ? `Catalog refresh failed: ${[...failed].map(([kind, error]) => `${kind}: ${error}`).join('; ')}` : undefined

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error ?? 'unknown error')

/** Records the outcome of a read. The server's error text is replaced only
 *  when it is ours (a connection error stays as it is). */
function report(ctx: CatalogCtx, state: McpServerState, kind: Catalog, error?: { reason: unknown }): void {
  const failed = failures.get(state) ?? new Map<Catalog, string>()
  failures.set(state, failed)
  const before = describe(failed)
  if (!error) failed.delete(kind)
  else {
    const message = messageOf(error.reason)
    failed.set(kind, message)
    console.warn(`[MCP ${state.config.name}] ${kind} list refresh failed: ${message}`)
  }
  const after = describe(failed)
  if (after !== before && (state.error === undefined || state.error === before)) {
    state.error = after
    ctx.notifyChanged()
  }
}

/** Reads one catalog again. True: the state holds a new list. */
export async function refreshCatalog(ctx: CatalogCtx, id: string, state: McpServerState, kind: Catalog): Promise<boolean> {
  const current = begin(state, kind)
  const list = (method: string, key: string) =>
    collectMcpList<Item>((name, params) => ctx.rpcRequest(id, name, params), method, key).catch(error => {
      // An older server may advertise resources and know nothing of their templates.
      if (kind !== 'tools' && isUnknownMethod(error)) return []
      throw error
    })
  const reads = kind !== 'resources' ? [list(`${kind}/list`, kind)]
    : [list('resources/list', 'resources'), list('resources/templates/list', 'resourceTemplates')]
  const [main, templates] = await Promise.allSettled(reads)
  // A disconnect rejects every read under way: it is no failure of the lists.
  if (!current() || state.status === 'disconnected' || state.status === 'error') return false
  if (main?.status === 'fulfilled') apply(state, kind, main.value)
  if (templates?.status === 'fulfilled') state.resourceTemplates = templates.value.map(template)
    .filter(item => item.uriTemplate)
  report(ctx, state, kind, [main, templates].find(read => read?.status === 'rejected'))
  return main?.status === 'fulfilled' || templates?.status === 'fulfilled'
}

/** The resources and prompts of a connector that has just connected. */
export async function loadContent(ctx: CatalogCtx, id: string, state: McpServerState): Promise<void> {
  failures.delete(state)
  await Promise.all((['resources', 'prompts'] as const)
    .filter(kind => state.capabilities && kind in state.capabilities)
    .map(kind => refreshCatalog(ctx, id, state, kind)))
}

function apply(state: McpServerState, kind: Catalog, items: Item[]): void {
  if (kind === 'resources') state.resources = items.map(resource).filter(item => item.uri)
  else if (kind === 'prompts') state.prompts = items.map(prompt).filter(item => item.name)
  else {
    state.tools = items.map(tool => tool.name)
    state.toolSchemas.clear()
    for (const tool of items) state.toolSchemas.set(tool.name, tool as never)
  }
}

const resource = (item: Item): McpResourceInfo => ({
  uri: String(item.uri ?? ''), name: String(item.name ?? item.uri ?? ''),
  description: item.description, mimeType: item.mimeType,
})
const template = (item: Item): McpResourceTemplateInfo => ({
  uriTemplate: String(item.uriTemplate ?? ''), name: String(item.name ?? item.uriTemplate ?? ''),
  description: item.description, mimeType: item.mimeType,
})
const prompt = (item: Item): McpPromptInfo => ({
  name: String(item.name ?? ''), description: item.description,
  arguments: Array.isArray(item.arguments) ? item.arguments : undefined,
})
