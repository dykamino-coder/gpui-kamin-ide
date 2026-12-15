import type { MarketplaceInfo } from './mcp-types.js'
import type { MonitorLine } from '@kamin/bridge-contracts/monitor-log'
import type { MonitorError } from '@kamin/bridge-contracts/monitor-log'

export interface BridgeApi4 {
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
  savePluginOptions(pluginId: string, values: Record<string, unknown>): Promise<{ ok: boolean }>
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
  // ─── VS Code integration ──────────────────────────────────
  isVscodeAvailable(): Promise<boolean>
  openInVscode(cwd: string): void
  // ─── Session activity (OSC spinner) ──────────────────────
  onSessionActivity(callback: (tabId: string, data: { rawTitle: string; isWorking: boolean }) => void): () => void
  // ─── FilePanel terminal (PTY) ────────────────────────
  shellsList(): Promise<
    Array<{
      id: string
      label: string
      command: string
      args: string[]
      icon?: string
    }>
  >
  ptySpawn(opts: { shellId?: string; cwd: string; cols: number; rows: number; tabId?: string }): Promise<{
    ptyId: string
    profile: {
      id: string
      label: string
      command: string
      args: string[]
      icon?: string
    }
  }>
  ptyWrite(ptyId: string, data: string): void
  ptyResize(ptyId: string, cols: number, rows: number): void
  ptyKill(ptyId: string): void
  onPtyData(callback: (e: { ptyId: string; data: string }) => void): () => void
  onPtyExit(callback: (e: { ptyId: string; exitCode: number; signal?: number }) => void): () => void
  // ─── FilePanel file viewer ───────────────────────────
  fileViewerRead(filePath: string): Promise<{ content: string; mtimeMs: number; size: number }>
  fileViewerReadBinary(filePath: string): Promise<{ base64: string; mtimeMs: number; size: number }>
  fileViewerWrite(filePath: string, content: string, expected?: { content: string; mtimeMs: number; size: number }): Promise<{ mtimeMs: number; size: number }>
  fileViewerWatch(filePath: string): void
  fileViewerUnwatch(filePath: string): void
  onFileViewerExternalChange(callback: (e: { path: string; content: string; mtimeMs: number }) => void): () => void
  // ─── FilePanel project tree ──────────────────────────
  fileTreeListDir(dir: string): Promise<
    Array<{
      name: string
      path: string
      isDir: boolean
      mtimeMs: number
      size: number
    }>
  >
  fileTreeRename(oldPath: string, newPath: string): Promise<{ mtimeMs: number; size: number }>
  fileTreeWatch(root: string): void
  fileTreeUnwatch(root: string): void
  onFileTreeChange(callback: (e: { root: string; changedDir: string; changedPath?: string }) => void): () => void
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
  /** Generic IPC pass-through used by a few panels that talk to dynamic
   *  channels (whisper, plugin auth modals). New code should add a typed
   *  method instead — this exists for parity with preload's open invoke. */
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
}
