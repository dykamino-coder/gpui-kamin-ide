// The external MCP connectors, as the rest of Bridge sees them: the list, the
// changes the user makes, the tools they offer and the calls to them. Connections: ./connections.ts. Finding connectors: ./connector-scan.ts. Tools of
// stopped connectors: ./lazy-tools.ts. Telling the page and the chats:
// ./catalog-publication.ts. The person's own connectors on disk: ./own-connectors.ts.
import { randomUUID } from 'crypto'
import { bridgeHome } from '../bridge-home'
import type { BrowserWindow } from '@kaminide/host-compat'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type {
  ExternalMcpServerConfig,
  ExternalMcpServerInfo,
  McpPromptInfo,
  McpResourceInfo,
  McpResourceTemplateInfo,
  McpServerStart,
} from '../../shared/types'
import { CatalogPublication } from './catalog-publication'
import { dispatchRpcRequest } from './connection-lifecycle'
import { Connections, MAX_RECONNECT_ATTEMPTS } from './connections'
import { ConnectorScan } from './connector-scan'
import { contentCatalog, publishedPrompt, publishedResource, type ExternalContentCatalog } from './content-catalog'
import { LazyTools, mcpConnectionFingerprint } from './lazy-tools'
import * as oauthBridge from './oauth-bridge'
import type { OAuthServerMetadata } from './oauth-flow'
import { deleteTokens, type StoredTokens } from './oauth-store'
import { addConnector, isOwnConnector, migrateLegacyConnectors, removeConnector, saveConnector } from './own-connectors'
import { ProjectConsent, awaitsConsent } from './project-consent'
import { handleServerFrame, type MessageHandlerCtx } from './server-frames'
import { newServerState } from './server-state'
import { startReport } from './start-report'
import { SwitchedOff } from './switched-off'
import { appendLog, clearTestLog, getTestLog, type McpTestLogEntry } from './test-log'
import { errorResult, externalToolResult } from './tool-result'
import type { McpResult } from './tool-registry'
import { serverIdentity, ToolViews, type ExternalToolSchema } from './tool-views'
import type { McpServerState, TransportContext } from './transports/context'
import { callHttpTool } from './transports/http'
import { sseJsonRpcRequest } from './transports/sse-legacy'
import { callStdioTool } from './transports/stdio'
import { callWsTool } from './transports/ws'

export type { ExternalContentCatalog } from './content-catalog'
export type { McpTestLogEntry } from './test-log'

export class McpServerManager {
  private disposed = false
  private readonly shutdown = new AbortController()
  /** @internal */
  readonly servers = new Map<string, McpServerState>()
  /** Callback invoked whenever the set of connected tools changes */
  onToolsChanged: (() => void) | null = null

  private readonly lazy = new LazyTools()
  private readonly views = new ToolViews(this.servers, (state, toStart) => this.lazy.of(state, toStart))
  private readonly switchedOff = new SwitchedOff()
  private readonly consent = new ProjectConsent()
  private readonly publication = new CatalogPublication({
    showServers: () => this.showServers(),
    catalogKey: () => JSON.stringify(this.views.all().map(folder =>
      [this.getExternalToolSchemas(folder), this.getExternalContentCatalog(folder), this.getStartReports(folder)])),
    connecting: () => [...this.servers.values()].some(state => state.status === 'connecting'),
    offer: () => this.onToolsChanged,
  })
  /** The list, or the state of a connector in it, changed. */
  readonly onDidChangeServers = this.publication.onDidChange
  private readonly connections = new Connections({
    servers: this.servers,
    ctx: () => this.ctx(),
    rpcRequest: (id, method, params) => this.rpcRequest(id, method, params),
    offerTools: this.publication.offerNow,
  })
  private readonly scan = new ConnectorScan({
    servers: this.servers, views: this.views, consent: this.consent, switchedOff: this.switchedOff,
    connections: this.connections,
    found: () => {
      this.askConsent()
      this.publication.notifyChanged()
    },
    connect: wanted => this.connectEnabled(wanted),
  })

  private readonly migration = migrateLegacyConnectors()
  constructor(private readonly window: BrowserWindow) {}

  /** What the transports may use. Built anew for every use: `onToolsChanged`
   *  may be set after construction, and a call brings its own signal and chat. */
  private ctx(signal?: AbortSignal, tabId?: string | null): TransportContext {
    return {
      shutdownSignal: signal ? AbortSignal.any([this.shutdown.signal, signal]) : this.shutdown.signal,
      window: this.window,
      servers: this.servers,
      appendLog: (id, level, msg) => this.appendLog(id, level, msg),
      notifyChanged: this.publication.notifyChanged,
      onToolsChanged: this.publishing(),
      handleServerMessage: (id, msg, sendResponse, ended) => handleServerFrame(this.msgCtx(), id, msg, sendResponse, ended, tabId),
      buildHttpHeaders: id => oauthBridge.httpHeadersFor(id, this.servers.get(id)!),
      tryRefreshTokens: id => oauthBridge.tryRefreshTokens(id, this.servers.get(id)),
      saveConfig: id => this.keep(id),
      setDiscoveredOAuthMetadata: (id, asUrl, scopes) => {
        if (oauthBridge.setDiscoveredOAuthMetadata(this.servers.get(id), asUrl, scopes)) this.signInChanged(id)
      },
      onUnexpectedDisconnect: this.connections.scheduleReconnect,
    }
  }

  private msgCtx(): MessageHandlerCtx {
    return {
      servers: this.servers,
      window: this.window,
      notifyChanged: this.publication.notifyChanged,
      onToolsChanged: this.publishing(),
      rpcRequest: (id, method, params) => this.rpcRequest(id, method, params),
    }
  }

  private publishing(): (() => void) | null {
    return this.onToolsChanged ? this.publication.offerNow : null
  }

  private showServers(): boolean {
    if (this.window.isDestroyed()) return false
    // Within the publication's interval: it compares every schema and writes a file.
    this.lazy.harvest(this.servers.values())
    emitPageEvent(this.window.webContents, 'mcp-servers-changed', this.getServers())
    return true
  }

  private rpcRequest(id: string, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return dispatchRpcRequest(this.ctx(signal), id, method, params)
  }

  /** A chat with this folder opened: its own connectors are scanned for. */
  addProjectRoot(cwd: string): void {
    this.scan.addFolder(cwd)
  }

  /** The folder's last chat closed: its own connectors stop. */
  removeProjectRoot(cwd: string): void {
    this.scan.removeFolder(cwd)
  }

  /** Finds the connectors and connects the enabled ones; their failures reach
   *  their status. Also the way to reload them (a plugin installed, a sync). */
  async initAll(): Promise<void> {
    if (this.migration) await this.migration
    if (this.disposed) return
    await this.scan.run()
    if (this.disposed) return
    oauthBridge.migrateLegacyTokens(this.servers.values())
    // One that spent its reconnect budget on an unchanged config stays given
    // up: a reload would start the churn again that the budget stops.
    await this.connectEnabled(state => (state.reconnectAttempts ?? 0) < MAX_RECONNECT_ATTEMPTS)
  }

  private connectEnabled(wanted: (state: McpServerState) => boolean): Promise<void> {
    return this.connections.connectEnabled(state => wanted(state) && !this.lazy.canWait(state))
  }

  private askConsent(): void {
    this.consent.ask([...this.servers.values()].map(state => state.config).filter(config =>
      awaitsConsent(config) && !this.switchedOff.has(config)), (id, allow) => { void this.toggleServer(id, allow).catch(() => console.warn('[MCP] Decision was not saved')) })
  }
  // ─── Tool schema export ───────────────────────────────

  /**
   * Get full tool schemas of the connectors a chat with this folder sees.
   * Used to register external tools with the server so Claude CLI can see them.
   */
  getExternalToolSchemas(folder?: string): ExternalToolSchema[] {
    return this.views.schemas(folder)
  }

  /** How far each connector of the view got in starting. */
  getStartReports(folder?: string): McpServerStart[] {
    return [...this.views.visible(folder).values()].flatMap(state =>
      (state.config.enabled && startReport(state, this.lazy.of(state)?.length)) || [])
  }

  /** Flatten external MCP resources/prompts into the bridge's single MCP
   * server namespace while retaining enough routing metadata for read/get. */
  getExternalContentCatalog(folder?: string): ExternalContentCatalog {
    return contentCatalog(this.views.visible(folder))
  }

  async readCatalogResource(uri: string, templateServerId?: string, signal?: AbortSignal, folder?: string): Promise<unknown> {
    const servers = this.views.visible(folder)
    if (templateServerId && servers.has(templateServerId)) return this.readResource(templateServerId, uri, signal)
    const item = templateServerId ? undefined : publishedResource(servers, uri)
    if (!item) throw new Error(`External MCP resource not found: ${uri}`)
    return this.readResource(item.serverId, item.rawUri, signal)
  }

  async getCatalogPrompt(name: string, args?: Record<string, unknown>, signal?: AbortSignal, folder?: string): Promise<unknown> {
    const item = publishedPrompt(this.views.visible(folder), name)
    if (!item) throw new Error(`External MCP prompt not found: ${name}`)
    return this.getPromptContent(item.serverId, item.rawName, args, signal)
  }

  // ─── Public API ───────────────────────────────────────

  private serverTools(s: McpServerState): Pick<ExternalMcpServerInfo, 'tools' | 'toolInfos' | 'onDemand'> {
    const cached = this.lazy.of(s)
    if (cached?.length) {
      return {
        onDemand: true,
        tools: cached.map(t => t.name),
        toolInfos: cached.map(({ name, description }) => ({ name, description })),
      }
    }
    return {
      tools: s.tools,
      toolInfos: s.tools.map(name => ({ name, description: s.toolSchemas.get(name)?.description })),
    }
  }

  /** Get all servers with their status */
  getServers(): ExternalMcpServerInfo[] {
    return Array.from(this.servers.values()).map(s => ({
      ...s.config,
      status: s.status,
      ...this.serverTools(s),
      resources: s.resources,
      resourceTemplates: s.resourceTemplates,
      prompts: s.prompts,
      error: s.error, warning: s.warning, protocolVersion: s.protocolVersion, revisionRefusal: s.revisionRefusal, start: startReport(s, this.lazy.of(s)?.length),
    }))
  }

  /** Get the resources advertised by a connected server. */
  getResources(id: string): McpResourceInfo[] {
    return this.servers.get(id)?.resources ?? []
  }

  /** Get the resource templates advertised by a connected server. */
  getResourceTemplates(id: string): McpResourceTemplateInfo[] {
    return this.servers.get(id)?.resourceTemplates ?? []
  }

  /** Get the prompts advertised by a connected server. */
  getPrompts(id: string): McpPromptInfo[] {
    return this.servers.get(id)?.prompts ?? []
  }

  private async catalogRequest(id: string, method: string, params: Record<string, unknown>, signal?: AbortSignal) {
    if (this.servers.get(id)?.status !== 'connected') throw new Error('Server not connected')
    return this.rpcRequest(id, method, params, signal)
  }

  readResource(id: string, uri: string, signal?: AbortSignal): Promise<unknown> {
    return this.catalogRequest(id, 'resources/read', { uri }, signal)
  }

  getPromptContent(id: string, name: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return this.catalogRequest(id, 'prompts/get', { name, ...(args ? { arguments: args } : {}) }, signal)
  }

  /** Save the resolved preset before launching it. Avoid replacing an existing
   *  user connector when discovery and Add run concurrently. */
  async addInstalledPreset(config: Omit<ExternalMcpServerConfig, 'id'>): Promise<ExternalMcpServerInfo> {
    const name = config.name.trim()
    const conflict = (other: string) => other.trim().toLowerCase() === name.toLowerCase()
    await addConnector({ ...config, name }, written => {
      if (this.disposed || !name) throw new Error('Connector unavailable')
      if (written.some(conflict) || this.getServers().some(s => conflict(s.name)))
        throw new Error('A connector with that name already exists')
    })
    return this.addServer({ ...config, name }, true)
  }

  /** Add a new external MCP server. Throws when it could not be saved. */
  async addServer(config: Omit<ExternalMcpServerConfig, 'id'>, saved = false): Promise<ExternalMcpServerInfo> {
    const fullConfig: ExternalMcpServerConfig = {
      ...config,
      id: randomUUID(),
      autoDiscovered: config.autoDiscovered ?? true,
      sourceType: config.sourceType ?? 'user',
      sourcePath: config.sourcePath ?? bridgeHome().connectors,
    }
    if (!saved) await saveConnector(fullConfig, { create: true })

    await this.switchedOff.set(fullConfig, !fullConfig.enabled)
    if (this.disposed) throw new Error('MCP manager is disposed')
    return this.publishSaved(fullConfig, this.current(fullConfig))
  }

  // A scan can refresh or rediscover the connector during either file write.
  private current(config: ExternalMcpServerConfig) {
    const key = serverIdentity(config)
    return [...this.servers.values()].find(s => serverIdentity(s.config) === key)
  }

  private publishSaved(next: ExternalMcpServerConfig, found?: McpServerState): ExternalMcpServerInfo {
    const id = found?.config.id ?? next.id
    const enabled = !this.switchedOff.has(next) && !awaitsConsent(next)
    let state = found
    if (!state || mcpConnectionFingerprint(state.config) !== mcpConnectionFingerprint(next) ||
        JSON.stringify(state.config.oauth) !== JSON.stringify(next.oauth)) {
      if (state) this.connections.disconnect(id)
      state = newServerState({ ...next, id, enabled })
      this.servers.set(id, state)
    } else state.config = { ...next, id, enabled }
    if (enabled) void this.connections.connect(id)
    else this.connections.disconnect(id)
    this.publication.notifyChanged()
    return { ...state.config, status: state.status, tools: state.tools }
  }

  /** Remove a server */
  async removeServer(id: string): Promise<void> {
    const state = this.servers.get(id)
    if (!state) return

    const { url, name } = state.config
    // First: one that stays in its file would be back at the next start.
    if (isOwnConnector(state.config)) await removeConnector(name)
    this.connections.disconnect(id)
    this.servers.delete(id)
    this.lazy.forget(state.config)
    const forgotten = this.switchedOff.forget(state.config)
    if (url) {
      try {
        deleteTokens(url)
      } catch (error) {
        console.error(`[MCP OAuth] The sign-in of the removed connector "${name}" stays on disk:`, error)
      }
    }
    this.publication.notifyChanged()
    // Explicit removal must reach live tabs even while another connector is
    // connecting. It has no process/exit callback when served from lazy cache.
    this.publication.offerNow()
    await forgotten
  }

  /** Only user connectors are editable. A rename keeps the source metadata. */
  async updateServer(id: string, patch: Partial<Omit<ExternalMcpServerConfig, 'id'>>): Promise<ExternalMcpServerInfo | null> {
    const state = this.servers.get(id)
    if (!state) return null
    const prev = state.config
    if (prev.sourceType === 'plugin' || prev.sourceType === 'project') return null

    const oldName = prev.name
    // Reject a rename that collides with a DIFFERENT server's name — both would
    // have the same key in `mcp.json` and one would be silently lost
    // on the next save/restart. The UI validates first, but guard here too.
    const newName = patch.name ?? oldName
    if (newName !== oldName) {
      for (const [otherId, s] of this.servers) {
        if (otherId !== id && s.config.name === newName) return null
      }
    }
    // Merge editable fields; keep the id + how/where this server was sourced.
    const next = {
      ...prev, ...patch, id: prev.id, sourceType: prev.sourceType,
      sourcePath: prev.sourcePath, autoDiscovered: prev.autoDiscovered,
    }

    await saveConnector(next, { create: true, oldName })
    await Promise.all([this.switchedOff.forget(prev), this.switchedOff.set(next, !next.enabled)])
    const current = this.current(next) ?? this.current(prev)
    if (this.disposed || !current || !isOwnConnector(current.config)) return null
    return this.publishSaved(next, current)
  }

  /** Toggle server enabled/disabled */
  async toggleServer(id: string, enabled: boolean): Promise<void> {
    const config = this.servers.get(id)?.config
    if (!config) return
    await Promise.all([enabled && this.consent.allow(config), this.switchedOff.set(config, !enabled)])
    const state = this.current(config)
    if (this.disposed || !state || state.config.sourceType !== config.sourceType ||
        state.config.consent?.key !== config.consent?.key ||
        this.switchedOff.has(state.config) === enabled) return
    state.config = { ...this.consent.resolve(state.config), enabled }
    if (state.config.consent) this.askConsent()
    if (enabled) await this.connections.connect(state.config.id)
    else this.connections.disconnect(state.config.id)
    this.publication.notifyChanged()
    this.publication.offerNow()
  }

  /** Test connection to a server. Clears the previous log so the user gets
   *  a clean trace of THIS attempt (otherwise repeated Tests accumulate and
   *  it's unclear which lines are fresh). */
  async testServer(id: string): Promise<{ ok: boolean; tools: string[]; error?: string }> {
    const waiting = this.servers.get(id)?.config
    if (waiting && awaitsConsent(waiting)) return { ok: false, tools: [], error: 'Allow this server first.' }
    this.clearTestLog(id)
    this.appendLog(id, 'info', '[test] starting connection test')
    try {
      // Probe the existing transport without replacing its live process or
      // interrupting tool calls. Initial discovery is itself a connection test.
      const current = this.servers.get(id)
      if (current?.status === 'connected') {
        this.appendLog(id, 'info', '[test] ping existing connection')
        await this.rpcRequest(id, 'ping', {})
      } else {
        await this.connections.connect(id)
      }
      const state = this.servers.get(id)
      const ok = state === current && state?.status === 'connected'
      if (ok) {
        this.appendLog(id, 'info', `[test] ok — ${state?.tools.length ?? 0} tools discovered`)
      } else {
        this.appendLog(id, 'error', `[test] failed — ${state?.error || 'unknown error'}`)
      }
      return { ok, tools: state?.tools ?? [], error: state?.error }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.appendLog(id, 'error', `[test] exception — ${msg}`)
      return { ok: false, tools: [], error: msg }
    }
  }

  /** The id of the connector that serves this tool name for a chat with this folder. */
  externalServerOf(toolName: string, folder?: string): string | undefined {
    return this.views.owner(toolName, folder)?.id
  }

  /** Execute a tool on an external server */
  async callTool(toolName: string, input: Record<string, unknown>, signal?: AbortSignal, onProgress?: () => void, folder?: string, tabId?: string | null): Promise<McpResult> {
    if (this.disposed) throw new Error('MCP manager is disposed')
    signal?.throwIfAborted()
    const found = this.views.owner(toolName, folder)
    // A stopped connector starts with the first call of one of its tools.
    if (found && found.state.status !== 'connected') {
      console.log(`[MCP] lazy start "${found.state.config.name}" for tool "${toolName}"`)
      await this.connections.connect(found.id)
    }
    const ctx = this.ctx(signal, tabId)
    ctx.onProgress = onProgress
    ctx.shutdownSignal?.throwIfAborted()
    if (!found || this.servers.get(found.id) !== found.state || found.state.status !== 'connected' || !found.state.tools.includes(found.raw))
      return errorResult('No external server has tool "' + toolName + '"')
    const { id, state, raw } = found
    if (state.config.type === 'http') return callHttpTool(ctx, id, raw, input)
    if (state.config.type === 'ws') return callWsTool(ctx, id, raw, input)
    if (state.config.type !== 'sse') return callStdioTool(ctx, id, raw, input)
    const result = await sseJsonRpcRequest(ctx, id, {
      jsonrpc: '2.0',
      id: state.nextRequestId++,
      method: 'tools/call',
      params: { name: raw, arguments: input },
    })
    return externalToolResult(result, state.toolSchemas.get(raw))
  }

  /** Final shutdown. In-flight discovery/connection completion must not respawn. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.shutdown.abort()
    this.onToolsChanged = null
    this.publication.dispose()
    this.scan.dispose()
    this.connections.dispose()
  }

  // ─── Sign-in: ./oauth-bridge.ts ─────────────────────

  /** What was learnt while connecting. Without it the connector still works till the next start. */
  private async keep(id: string) {
    const config = this.servers.get(id)?.config
    if (!config) return
    try {
      await saveConnector(config, { create: false })
    } catch (error) {
      console.error(`[MCP] The connector "${config.name}" was not saved:`, error)
    }
  }

  private async signInChanged(id: string) {
    await this.keep(id)
    this.publication.notifyChanged()
  }

  /** Save freshly acquired tokens (called from the OAuth flow launcher). */
  saveOAuthTokens(id: string, tokens: StoredTokens): void {
    oauthBridge.saveOAuthTokensFor(this.servers.get(id), tokens)
  }

  /** Merge newly registered OAuth credentials (Dynamic Client Registration). */
  async setOAuthClientCredentials(id: string, clientId: string, clientSecret?: string) {
    if (oauthBridge.setOAuthClientCredentialsFor(this.servers.get(id), clientId, clientSecret)) await this.signInChanged(id)
  }

  /** Remove stored tokens for a server (logout). */
  clearOAuthTokens(id: string): void {
    oauthBridge.clearOAuthTokensFor(this.servers.get(id))
  }

  /** Check whether a server currently has valid-looking stored tokens. */
  hasOAuthTokens(id: string): boolean {
    return oauthBridge.hasOAuthTokensFor(this.servers.get(id))
  }

  /** The authorization server metadata of a configured server. */
  getOAuthMetadata(id: string): Promise<OAuthServerMetadata | null> {
    return oauthBridge.getOAuthMetadataFor(this.servers.get(id))
  }

  // ─── Test log: ./test-log.ts ────────────────────────

  private appendLog(id: string, level: McpTestLogEntry['level'], msg: string): void {
    appendLog(this.window, this.servers.get(id), id, level, msg)
  }

  /** The kept lines, for a page that opens the log in the middle of a connect. */
  getTestLog(id: string): McpTestLogEntry[] {
    return getTestLog(this.servers.get(id))
  }

  clearTestLog(id: string): void {
    clearTestLog(this.window, this.servers.get(id), id)
  }
}
