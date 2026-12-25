import type { ExtensionSource } from './extension-source.js'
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
  /** Turns a skill, command or agent of Claude Code on or off in Bridge. */
  setComponentEnabled(filePath: string, enabled: boolean): Promise<void>
  /** Makes Bridge's own copy of one, which can be edited. */
  copyComponent(filePath: string): Promise<void>
  openSkill(filePath: string): Promise<void>
  readSkill(filePath: string): Promise<string | null>
  showSkillInFolder(filePath: string): Promise<void>
  // ─── Plugins ──────────────────────────────────────────
  listInstalledPlugins(): Promise<
    {
      name: string
      marketplace: string
      /** The folder whose files, switch and options are used. */
      source: ExtensionSource
      /** Other folders that hold the same plugin. */
      alsoIn: ExtensionSource[]
      version: string
      scope: string
      installPath: string
      isCached: boolean
    }[]
  >
  getPluginContents(pluginDir: string): Promise<PluginContents | null>
  /** What each plugin gives each engine: the report the host keeps ready. */
  pluginCompatibility(ask: CompatibilityAsk): Promise<CompatibilityAnswer>
  /** The kept report became another one. */
  onPluginCompatibilityChanged(cb: () => void): () => void
  syncPluginCache(pluginName: string, marketplace: string): Promise<{ version: string; cacheDir: string }>
  getPluginSourcePath(pluginName: string, marketplace: string): Promise<string | null>
  openFolder(folderPath: string): void
  revealInExplorer(filePath: string): void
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
  addMarketplace(
    name: string,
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
