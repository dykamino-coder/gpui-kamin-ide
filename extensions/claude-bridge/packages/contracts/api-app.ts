import type { ConnectionConfig } from './connection-types.js'
import type { LayoutState } from './tab-types.js'
import type { BridgeToken, HttpAnswer, HttpRequest, ServerVersion } from '@kamin/bridge-client/http'
import type { RendererIncidentSample } from './renderer-sample.js'

/** The host application: settings, preferences, working folder, files and clipboard, logs, voice input, version and links out. */
export interface AppApi {
  getLayout(): Promise<LayoutState>
  setLayout(patch: LayoutState): void
  getNotifications(): Promise<{ backgroundToasts: boolean }>
  setNotifications(patch: { backgroundToasts?: boolean }): void
  getTerminalPrefs(): Promise<{ useConptyDll: boolean }>
  setTerminalPrefs(patch: { useConptyDll?: boolean }): Promise<void>
  setTheme(theme: 'dark' | 'light'): void
  testNotification(variant?: 'single' | 'burst' | 'sticky', tabId?: string): Promise<{ ok: boolean }>
  onToastRoute(callback: (payload: { tabId: string; requestId?: string }) => void): () => void
  /** Панель Tools попросила раскрыть применения тула в чате. */
  onToolUsageOpen(callback: (toolName: string) => void): () => void
  /** Применения тула из полного кэша хоста (панель Tools, inline-просмотр). */
  getToolUsageEntries(tabId: string, toolName: string): Promise<unknown[]>
  /** Из панели Tools: открыть fullscreen применений тула (relay через extension). */
  openToolUsage(toolName: string): void
  pathExists(p: string): Promise<boolean>
  /** OS clipboard write via the host (works from sandboxed iframes where
   *  navigator.clipboard requires document focus). Channel: write-clipboard. */
  writeClipboard(text: string): Promise<void>
  /** OS clipboard read through the existing read-clipboard host channel. */
  readClipboard(): Promise<string>
  /** Paths of the files and folders on the OS clipboard (KaminIDE only). */
  readClipboardFiles(): Promise<string[]>
  // ─── App log collector (Customize → Logs) ─────────────
  listLogs(): Promise<import('./bridge-log.js').LogEntry[]>
  clearLogs(): Promise<void>
  onLogEntry(callback: (entry: import('./bridge-log.js').LogEntry) => void): () => void
  onLogsCleared(callback: (through: number) => void): () => void
  /** The user's standing instructions for the CURRENT token. Appended to (never
   *  replacing) the technical system prompt; applied to the next session. */
  getBasePrompt(): Promise<string>
  setBasePrompt(text: string): Promise<boolean>
  saveTextAs(text: string, defaultName?: string): Promise<{ ok: boolean; error?: string; filePath?: string }>
  // ─── Settings ─────────────────────────────────────────
  getConfig(): Promise<ConnectionConfig>
  /** Rejects when the settings were not saved. */
  setConfig(config: ConnectionConfig): Promise<void>
  forceSync(): Promise<{
    ok: boolean
    error?: string
    projectPath?: string | null
  }>
  getMachineId(): Promise<string>
  // ─── Working directory ────────────────────────────────
  getCwd(): Promise<string | null>
  onCwdChanged(callback: (cwd: string) => void): () => void
  onConfigReady(callback: (hasConfig: boolean) => void): () => void
  // ─── Folder picker ──────────────────────────────
  selectFolder(): Promise<string | null>
  // ─── Clipboard image ─────────────────────────────────
  saveClipboardImage(base64Data: string, mimeType: string): Promise<string>
  openImageDialog(): Promise<Array<{ path: string; base64: string; mimeType: string }>>
  openFileDialog(): Promise<Array<{
    path: string
    name: string
    ext: string
    base64: string
    mimeType: string
    isImage: boolean
  }>>
  transferFolder(request: import('./folder-transfer.js').FolderRequest): Promise<string>
  readUploadImage(path: string): Promise<string | null>
  saveDroppedFile(base64Data: string, name: string, operationId?: string): Promise<string>
  readFileAsBase64(filePath: string): Promise<{
    ok: boolean
    base64?: string
    mimeType?: string
    error?: string
  }>
  openExternal(url: string): Promise<boolean>
  // ─── Voice input (Whisper) ──────────────────────────
  whisperTranscribe(audioBase64: string, mimeType: string): Promise<{ text?: string; error?: string }>
  // ─── App info ───────────────────────────────────────
  getVersion(): string
  /** The open folder changed while this page was kept: re-read what came from it. */
  onWorkspaceFolderChanged?(callback: (epoch: number) => void): () => void
  // ─── The Bridge server over the host (the page's CSP blocks direct HTTP) ───
  createToken(httpBase: string, name: string): Promise<BridgeToken>
  serverVersion(httpBase: string): Promise<ServerVersion | null>
  serverFetch(httpBase: string, path: string, init?: Pick<HttpRequest, 'method' | 'headers' | 'body'>): Promise<HttpAnswer>
  /** A message in the host's shared notification UI; 0 keeps it until dismissed. */
  showNotification(severity: 'info' | 'warning' | 'error', message: string, durationMs?: number): void
  /** Customize → Synced data: what this client uploads of ~/.kbridge and each project's .claude. */
  getHomeSync(): Promise<HomeSyncView>
  setHomeSync(patch: { enabled?: boolean; off?: string[] }): Promise<HomeSyncView>
  /** Open a location in the active tab's project in the host editor; false when it could not. */
  openWorkspaceLocation(tabId: string, destination: string): Promise<boolean>
  /** This page's retained transcript counts, for the incident log. */
  reportRendererSample(sample: RendererIncidentSample): void
  // ─── VS Code integration ──────────────────────────────────
  /** Open the Bridge chat view. */
  openChat(): void
  isVscodeAvailable(): Promise<boolean>
  openInVscode(cwd: string): void
  /** Generic IPC pass-through used by a few panels that talk to dynamic
   *  channels (whisper, plugin auth modals). New code should add a typed
   *  method instead — this exists for parity with preload's open invoke. */
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
}

/** What this client uploads of ~/.kbridge: the whole upload and each category. */
export interface HomeSyncView {
  enabled: boolean
  off: string[]
  categories: ReadonlyArray<{ id: string; label: string }>
  /** The server the files go to. */
  server: string
  /** Why the last change was not completed. */
  error?: string
}
