// The external MCP connectors, as the rest of Bridge sees them: the list, the
// tools they offer and the calls to them. Changes the user makes: ./connector-changes.ts.
// Resources and prompts: ./connector-content.ts. Connections: ./connections.ts. Finding connectors: ./connector-scan.ts. Tools of
// stopped connectors: ./lazy-tools.ts. Telling the page and the chats:
// ./catalog-publication.ts. The person's own connectors on disk: ./own-connectors.ts.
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
import { testConnection } from './connection-test'
import { callConnectorTool } from './connector-call'
import { ConnectorChanges } from './connector-changes'
import { ConnectorContent } from './connector-content'
import { contentCatalog, type ExternalContentCatalog } from './content-catalog'
import { LazyTools } from './lazy-tools'
import * as oauthBridge from './oauth-bridge'
import type { OAuthServerMetadata } from './oauth-flow'
import type { StoredTokens } from './oauth-store'
import { migrateLegacyConnectors, saveConnector } from './own-connectors'
import { ProjectConsent, awaitsConsent } from './project-consent'
import { handleServerFrame, type MessageHandlerCtx } from './server-frames'
import { serverInfo } from './server-info'
import { startReport } from './start-report'
import { SwitchedOff } from './switched-off'
import { appendLog, clearTestLog, getTestLog, type McpTestLogEntry } from './test-log'
import { errorResult } from './tool-result'
import type { McpResult } from './tool-registry'
import { ToolViews, type ExternalToolSchema } from './tool-views'
import type { McpServerState, TransportContext } from './transports/context'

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

  private readonly changes = new ConnectorChanges({
    servers: this.servers, connections: this.connections, switchedOff: this.switchedOff, consent: this.consent,
    lazy: this.lazy, publication: this.publication,
    askConsent: () => this.askConsent(),
    disposed: () => this.disposed,
  })
  private readonly content = new ConnectorContent(this.servers, (id, method, params, signal) => this.rpcRequest(id, method, params, signal))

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
    await oauthBridge.migrateLegacyTokens(this.servers.values())
    if (this.disposed) return
    // Keep exhausted reconnect budgets for unchanged configurations.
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

  readCatalogResource(uri: string, templateServerId?: string, signal?: AbortSignal, folder?: string): Promise<unknown> {
    return this.content.readPublished(this.views.visible(folder), uri, templateServerId, signal)
  }

  getCatalogPrompt(name: string, args?: Record<string, unknown>, signal?: AbortSignal, folder?: string): Promise<unknown> {
    return this.content.publishedPrompt(this.views.visible(folder), name, args, signal)
  }

  // ─── Public API ───────────────────────────────────────

  /** Get all servers with their status */
  getServers(): ExternalMcpServerInfo[] {
    return Array.from(this.servers.values(), s => serverInfo(s, this.lazy.of(s)))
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

  readResource(id: string, uri: string, signal?: AbortSignal): Promise<unknown> {
    return this.content.readResource(id, uri, signal)
  }

  getPromptContent(id: string, name: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return this.content.getPromptContent(id, name, args, signal)
  }

  /** Save the resolved preset before launching it. */
  addInstalledPreset(config: Omit<ExternalMcpServerConfig, 'id'>): Promise<ExternalMcpServerInfo> {
    return this.changes.addInstalledPreset(config)
  }

  /** Add a new external MCP server. Throws when it could not be saved. */
  addServer(config: Omit<ExternalMcpServerConfig, 'id'>): Promise<ExternalMcpServerInfo> {
    return this.changes.addServer(config)
  }

  removeServer(id: string): Promise<void> {
    return this.changes.removeServer(id)
  }

  updateServer(id: string, patch: Partial<Omit<ExternalMcpServerConfig, 'id'>>): Promise<ExternalMcpServerInfo | null> {
    return this.changes.updateServer(id, patch)
  }

  toggleServer(id: string, enabled: boolean): Promise<void> {
    return this.changes.toggleServer(id, enabled)
  }

  /** Test connection to a server. */
  testServer(id: string): Promise<{ ok: boolean; tools: string[]; error?: string }> {
    return testConnection({
      servers: this.servers,
      connect: () => this.connections.connect(id),
      ping: () => this.rpcRequest(id, 'ping', {}),
      clearLog: () => this.clearTestLog(id),
      log: (level, msg) => this.appendLog(id, level, msg),
    }, id)
  }

  /** The id of the connector that serves this tool name for a chat with this folder. */
  externalServerOf(toolName: string, folder?: string): string | undefined {
    return this.views.owner(toolName, folder)?.id
  }

  /** Execute a tool on an external server */
  async callTool(toolName: string, input: Record<string, unknown>, signal?: AbortSignal, onProgress?: () => void, folder?: string, tabId?: string | null): Promise<McpResult> {
    if (this.disposed) throw new Error('MCP manager is disposed')
    const ctx = this.ctx(signal, tabId)
    ctx.shutdownSignal?.throwIfAborted()
    const found = this.views.owner(toolName, folder)
    if (found && found.state.status !== 'connected') {
      console.log(`[MCP] lazy start "${found.state.config.name}" for tool "${toolName}"`)
      await this.connections.connectForCall(found.id, ctx.shutdownSignal)
    }
    ctx.onProgress = onProgress
    ctx.shutdownSignal?.throwIfAborted()
    if (!found || this.servers.get(found.id) !== found.state || found.state.status !== 'connected' || !found.state.tools.includes(found.raw))
      return errorResult('No external server has tool "' + toolName + '"')
    return callConnectorTool(ctx, found, input)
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
  saveOAuthTokens(id: string, tokens: StoredTokens): Promise<void> {
    return oauthBridge.saveOAuthTokensFor(this.servers.get(id), tokens)
  }

  /** Merge newly registered OAuth credentials (Dynamic Client Registration). */
  async setOAuthClientCredentials(id: string, clientId: string, clientSecret?: string) {
    if (oauthBridge.setOAuthClientCredentialsFor(this.servers.get(id), clientId, clientSecret)) await this.signInChanged(id)
  }

  /** Remove stored tokens for a server (logout). */
  clearOAuthTokens(id: string): Promise<void> {
    return oauthBridge.clearOAuthTokensFor(this.servers.get(id))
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
