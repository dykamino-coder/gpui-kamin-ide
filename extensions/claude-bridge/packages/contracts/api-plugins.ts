import type { MarketplaceInfo, MarketplacePlugin } from './mcp-types.js'
import type { CompatibilityAnswer, CompatibilityAsk } from './plugin-compatibility.js'
import type { PluginContents } from './plugin-contents.js'
import type { MonitorError, MonitorLine } from './monitor-log.js'

/** Skills, agents and output styles; plugins and marketplaces, with the monitors and LSP servers plugins bring. */
export interface PluginsApi {
  // ─── Skills ─────────────────────────────────────────
  listSkills(tabId?: string): Promise<import('./skill-item.js').SkillItem[]>
  listAgents(): Promise<import('./agent-info.js').AgentInfo[]>
  listOutputStyles(): Promise<Array<{ name: string; description: string; path: string; source: string }>>
  createSkill(name: string, content: string): Promise<{ name: string; fileName: string; path: string }>
  deleteSkill(skillPath: string): Promise<void>
  openSkill(filePath: string): Promise<void>
  readSkill(filePath: string): Promise<string | null>
  showSkillInFolder(filePath: string): Promise<void>
  // ─── Plugins ──────────────────────────────────────────
  listInstalledPlugins(): Promise<
    {
      name: string
      marketplace: string
      version: string
      scope: string
      installPath: string
      /** Of its marketplace (MarketplaceInfo.address); empty when it is not known. */
      marketplaceAddress: string
      isCached: boolean
    }[]
  >
  getPluginContents(pluginDir: string): Promise<PluginContents | null>
  /** What each plugin gives each engine: the report the host keeps ready. */
  pluginCompatibility(ask: CompatibilityAsk): Promise<CompatibilityAnswer>
  /** The kept report became another one. */
  onPluginCompatibilityChanged(cb: () => void): () => void
  syncPluginCache(pluginName: string, marketplace: string): Promise<{ version: string; cacheDir: string }>
  /** The folder the plugin is declared in, or its installed copy. Rejects with the reason when there is neither. */
  getPluginSourcePath(pluginName: string, marketplace: string): Promise<string>
  /** Shows a folder, or a file selected in its folder; rejects with the reason. */
  openFolder(path: string): Promise<void>
  // ─── Marketplace / Plugin Browser ────────────────────
  listMarketplaces(): Promise<MarketplaceInfo[]>
  browseMarketplace(marketplaceName: string): Promise<MarketplacePlugin[]>
  onPluginsBrowseProgress(
    cb: (p: { marketplace: string; done: number; total: number; current: string | null }) => void,
  ): () => void
  browseNestedMarketplace(pluginPath: string): Promise<MarketplacePlugin[]>
  installPlugin(pluginName: string, marketplace: string, pluginPath: string): Promise<void>
  installLocalPlugin(): Promise<{
    name: string
    marketplace: string
    version: string
    installPath: string
  } | null>
  uninstallPlugin(pluginName: string, marketplace: string): Promise<void>
  setPluginEnabled(
    pluginId: string,
    enabled: boolean,
  ): Promise<{ ok: boolean; restartRequired?: boolean; error?: string }>
  /** `name`: null for the one it gives itself. When that is taken or cannot be a part
   *  of an id, it rejects with the code `MARKETPLACE_EXISTS` or `MARKETPLACE_NAME`. */
  addMarketplace(
    name: string | null,
    gitUrl: string,
    auth?: { username?: string; token?: string } | null,
  ): Promise<MarketplaceInfo>
  setMarketplaceAuth(
    name: string,
    auth: { username?: string; token?: string } | null,
  ): Promise<{ ok: boolean; error?: string; warning?: string }>
  removeMarketplace(name: string): Promise<void>
  updateMarketplace(name: string): Promise<{
    ok: boolean
    lastUpdated?: string
    error?: string
    changed?: boolean
  }>
  getPluginOptionsSchema(pluginId: string): Promise<{
    schema: Record<string, any>
    values: Record<string, unknown>
    sensitiveKeys: string[]
  }>
  savePluginOptions(pluginId: string, values: Record<string, unknown>): Promise<{ ok: boolean; restartRequired?: boolean }>
  listMonitors(): Promise<
    Array<{
      id: string
      tabId: string
      pluginId: string
      pluginName: string
      monitorName: string
      description: string
      command: string
      status: 'running' | 'exited' | 'error'
      startedAt: number
      exitCode?: number | null
    }>
  >
  getMonitorLog(id: string): Promise<MonitorLine[]>
  onMonitorError(cb: (payload: MonitorError) => void): () => void
  onMonitorOutput(cb: (payload: { id: string; entry: MonitorLine }) => void): () => void
  onMonitorStarted(
    cb: (payload: {
      id: string
      tabId: string
      pluginId: string
      pluginName: string
      monitorName: string
      description: string
      command: string
    }) => void,
  ): () => void
  onMonitorStopped(cb: (payload: { id: string }) => void): () => void
  onMonitorStatus(cb: (payload: { id: string; status: string; exitCode?: number | null }) => void): () => void
  listLspServers(): Promise<
    Array<{
      id: string
      pluginId: string
      serverKey: string
      extensions: string[]
      initialized: boolean
    }>
  >
  restartLspServers(): Promise<{ ok: boolean }>
  refreshAllMarketplaces(): Promise<{
    ok: boolean
    results?: Array<{
      name: string
      ok: boolean
      changed?: boolean
      error?: string
    }>
  }>
  setMarketplaceAutoUpdate(name: string, autoUpdate: boolean): Promise<{ ok: boolean; error?: string }>
  /** Событие ЗАВЕРШЕНИЯ, не успеха: `ok` отсутствует у прежних отправителей,
   *  поэтому его отсутствие читается как «исход неизвестен», а не как отказ. */
  onMarketplaceUpdated(cb: (payload: { name: string; ok?: boolean; error?: string }) => void): () => void
  // ─── Plugin source refresh (marketplace lifecycle) ───────
  refreshPluginSource(
    pluginName: string,
    marketplace: string,
  ): Promise<{
    ok: boolean
    changed?: boolean
    version?: string
    skipped?: string
    error?: string
    note?: string
  }>
  retryPluginSource(pluginName: string, marketplace: string): Promise<{ ok: boolean; error?: string }>
}
