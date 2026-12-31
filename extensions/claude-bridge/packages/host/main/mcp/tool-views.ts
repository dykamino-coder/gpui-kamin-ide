// What a chat sees of the connectors: those of the user and the plugins, and
// those of its own folder. A folder's connector takes the place of a common one
// with the same name, as in Claude Code.
import type { ExternalMcpServerConfig } from '../../shared/types'
import { exposedToolName, primaryToolName } from './content-catalog'
import { type HiddenPlugins, pluginOf } from './project-plugins'
import type { ProjectScopes } from './project-scope'
import type { CachedToolSchema } from './state-persistence'
import type { McpServerState } from './transports/context'

/** Tool schema returned by getExternalToolSchemas() */
export interface ExternalToolSchema {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  serverName: string
}

/** Tells the same connector found again. A name is one per folder and file. */
export const serverIdentity = (config: ExternalMcpServerConfig): string =>
  config.projectRoot ? JSON.stringify([config.name, config.projectRoot, config.sourcePath ?? '']) : config.name

export class ToolViews {
  /** Identities of the connectors of each open folder whose view is not the common one. */
  private own = new Map<string, Set<string>>()
  private hidden: HiddenPlugins = new Map()
  /** Tool names that more than one connector of a view has or had: '' is the common view. */
  private readonly shared = new Map<string, Set<string>>([['', new Set()]])

  /** `cached`: the tools of a connector that is started by its first call;
   *  with `toStart`, also of one that is starting now. */
  constructor(
    private readonly servers: Map<string, McpServerState>,
    private readonly cached: (state: McpServerState, toStart?: boolean) => CachedToolSchema[] | null,
  ) {}

  setScopes(scopes: ProjectScopes, hidden: HiddenPlugins): void {
    this.hidden = hidden
    this.own = new Map([...scopes].filter(([folder, configs]) => configs.length || hidden.has(folder))
      .map(([folder, configs]) => [folder, new Set(configs.map(serverIdentity))]))
  }

  /** The common view and every folder with its own connectors. */
  all(): Array<string | undefined> {
    return [undefined, ...this.own.keys()]
  }

  visible(folder?: string): Map<string, McpServerState> {
    const own = folder === undefined ? undefined : this.own.get(folder)
    const hidden = folder === undefined ? undefined : this.hidden.get(folder)
    const seen = new Map<string, McpServerState>()
    const taken = new Set<string>()
    if (own) for (const [id, state] of this.servers) {
      if (!state.config.enabled || !own.has(serverIdentity(state.config))) continue
      seen.set(id, state)
      taken.add(state.config.name)
    }
    for (const [id, state] of this.servers) {
      if (!state.config.projectRoot && !taken.has(state.config.name) && !hidden?.has(pluginOf(state.config))) seen.set(id, state)
    }
    return seen
  }

  private sharedNames(folder?: string): Set<string> {
    const view = folder !== undefined && this.own.has(folder) ? folder : ''
    let names = this.shared.get(view)
    if (!names) this.shared.set(view, names = new Set(this.shared.get('')))
    return names
  }

  /** Full tool schemas of the view, live connectors first. */
  schemas(folder?: string, visible = this.visible(folder)): ExternalToolSchema[] {
    // Keep both names stable through lazy starts and reconnects. A stale
    // unqualified call must not be silently routed to a different peer.
    const shared = this.sharedNames(folder)
    const states = [...visible.values()]
    const owners = new Map<string, McpServerState>()
    for (const state of states) {
      for (const raw of (state.status === 'connected' ? state.tools : this.cached(state)?.map(t => t.name)) ?? []) {
        const name = primaryToolName(state, raw)
        if (owners.has(name) && owners.get(name) !== state) shared.add(name)
        owners.set(name, state)
      }
    }
    const schemas = new Map<string, ExternalToolSchema>()
    const add = (state: McpServerState, tool: { name: string; description?: string; inputSchema?: Record<string, unknown> }) => {
      const name = exposedToolName(state, tool.name, shared)
      if (!schemas.has(name)) schemas.set(name, {
        name, description: tool.description || `Tool from ${state.config.name}`,
        inputSchema: tool.inputSchema || { type: 'object', properties: {} }, serverName: state.config.name,
      })
    }
    for (const state of states) if (state.status === 'connected') for (const tool of state.toolSchemas.values()) add(state, tool)
    // Served from the disk cache; the connector starts with the first call.
    for (const state of states) for (const tool of this.cached(state) ?? []) add(state, tool)
    return [...schemas.values()]
  }

  /** The connector a tool name of the view belongs to, a live one before one that a call has to start. */
  owner(toolName: string, folder?: string): { id: string; state: McpServerState; raw: string } | undefined {
    const shared = this.sharedNames(folder)
    const servers = this.visible(folder)
    const find = (names: (state: McpServerState) => string[] | undefined) => {
      for (const [id, state] of servers) {
        const raw = names(state)?.find(name => exposedToolName(state, name, shared) === toolName)
        if (raw !== undefined) return { id, state, raw }
      }
    }
    return find(state => state.status === 'connected' ? state.tools : undefined)
      ?? find(state => this.cached(state, true)?.map(tool => tool.name))
  }
}