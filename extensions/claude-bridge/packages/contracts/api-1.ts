import type { ConnectionConfig } from './connection-types.js'
import type { TabInfo } from './tab-types.js'
import type { PersistedTabState } from './tab-types.js'
import type { StartState } from './tab-types.js'
import type { ConnectionState } from './connection-types.js'
import type { LayoutState } from './tab-types.js'
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import type { PermissionRequest } from './mcp-types.js'
import type { PermissionDecision } from '@kamin/bridge-contracts/permission-policy'
import type { McpActivity } from './mcp-types.js'
import type { StreamingTextDelta } from '@kamin/bridge-contracts/streaming-delta'
import type { HistoryRange } from '@kamin/bridge-contracts/history-range'

export interface BridgeApi1 {
  // ─── Tabs ──────────────────────────────────────────────
  createTab(config: ConnectionConfig): Promise<string>
  closeTab(tabId: string): void
  disconnectTab(tabId: string): void
  reconnectTab(tabId: string): void
  chooseNewConversation(tabId: string): void
  retryStoredConversation(tabId: string): void
  /** VSIX-only: ask the CLI to regenerate this session's AI title from chat. */
  regenerateTitle(tabId: string): void
  switchTab(tabId: string): void
  listTabs(): Promise<TabInfo[]>
  /** The host's whole tab list with its revision (absent on an older host). */
  listTabSnapshot?(): Promise<{ revision: number; tabs: TabInfo[] }>
  getActiveTab(): Promise<string | null>
  onTabCreated(callback: (tab: TabInfo) => void): () => void
  onTabClosed(callback: (tabId: string) => void): () => void
  onTabSwitched(callback: (tabId: string | null, sequence?: number, generation?: number) => void): () => void
  /** `revision`: the host's list revision (tab:list-snapshot numbers the same list). */
  onTabListChanged(callback: (tabs: TabInfo[], revision?: number) => void): () => void
  saveTabsState(tabs: PersistedTabState[]): Promise<{ ok: boolean; error?: string }>
  restoreTabsState(): Promise<PersistedTabState[]>
  /** What a page needs to draw its first screen, in one reply (absent on an older host). */
  getStartState?(): Promise<StartState>
  // ─── Connection (legacy, for settings panel) ──────────
  connect(config: ConnectionConfig): void
  disconnect(): void
  getConnectionState(): Promise<ConnectionState>
  onConnectionStateChange(callback: (tabId: string, state: ConnectionState) => void): () => void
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
  // ─── App log collector (Customize → Logs) ─────────────
  listLogs(): Promise<import('@kamin/bridge-contracts/bridge-log').LogEntry[]>
  clearLogs(): Promise<void>
  onLogEntry(callback: (entry: import('@kamin/bridge-contracts/bridge-log').LogEntry) => void): () => void
  onLogsCleared(callback: (through: number) => void): () => void
  // ─── PTY (per-tab) ────────────────────────────────────
  sendInput(tabId: string, data: string): void
  /** Abort upstream + SIGINT CLI; optional host queue IDs only dismiss restored display rows. */
  interruptSession(tabId: string, dismissedQueueIds?: string[]): void
  /** Escape: stop the turn and return every message no engine has taken yet
   *  (each as a refusal its sending view returns to its draft, once). */
  escapeSession(tabId: string, dismissedQueueIds?: string[], mode?: 'restore'): void
  /** Take back the drafts (text and attachments) of this tab's refused
   *  messages, all or these ids; the host hands each out once. */
  claimRefusalRestores(
    tabId: string,
    ids?: string[],
  ): Promise<import('@kamin/bridge-contracts/workspace-draft').RefusalRestore[]>
  resolveKeptRefusal(tabId: string, id: string, action: 'restore' | 'discard'): Promise<'done' | 'missing'>
  /** A message's whole draft by id: a view gets only a preview of a long one. */
  submissionDraft(tabId: string, id: string): Promise<import('@kamin/bridge-contracts/workspace-draft').WorkspaceDraft | null>
  /** The user is typing in a chat its server put to sleep: start the CLI now. */
  warmSession(tabId: string): void
  /** Submit a full user message via server-side paste + quiet-window Enter gate. */
  submitText(
    tabId: string,
    text: string,
    submissionId?: string,
    original?: { text: string; attachments: Array<{ path: string; name: string; ext: string; dataUri?: string }> },
  ): void
  submissionAction(
    tabId: string,
    id: string,
    action: 'cancel' | 'push' | 'interrupt' | 'steer' | 'close-dialog' | 'dismiss',
    dialogEpoch?: string,
  ): void
  onSubmission(callback: (tabId: string, data: SubmissionUpdate) => void): () => void
  resize(tabId: string, cols: number, rows: number): void
  /** `mark` names a console frame the server holds its CLI for until a view
   *  reports it drawn (reportTerminalDrawn); absent on unstamped output. */
  onOutput(callback: (tabId: string, data: string, mark?: number) => void): () => void
  /** This view's console of `tabId` has parsed every frame up to `mark`;
   *  null: it no longer draws that console. */
  reportTerminalDrawn(tabId: string, mark: number | null): void
  onExit(callback: (tabId: string, code: number) => void): () => void
  // KaminIDE host Monaco editor's active file + selection, for the composer's
  // "attach file" toggle. null when no text editor is active.
  onEditorSelection(
    callback: (
      sel: {
        path: string
        startLine: number
        endLine: number
        text: string
      } | null,
    ) => void,
  ): () => void
  // Pull the current host-editor selection on mount (seeds before the first
  // onEditorSelection event fires).
  getEditorSelection(): Promise<{
    path: string
    startLine: number
    endLine: number
    text: string
  } | null>
  // ─── MCP permissions ──────────────────────────────────
  onPermissionRequest(callback: (tabId: string, req: PermissionRequest) => void): () => void
  onPermissionResolved(callback: (tabId: string, data: { requestId: string }) => void): () => void
  /** `tabId` names the card's tab: only that tab's pending request is answered. */
  respondPermission(requestId: string, decision: PermissionDecision, tabId?: string): void
  // ─── MCP activity (per-tab) ───────────────────────────
  onMcpActivity(callback: (tabId: string, call: McpActivity) => void): () => void
  // ─── JSONL Viewer (per-tab) ──────────────────────────
  onJsonlEntries(cb: (tabId: string, entries: any[]) => void): () => void
  onJsonlStatus(cb: (tabId: string, status: { status: string; filePath?: string; error?: string }) => void): () => void
  onJsonlSubagentEntries(cb: (tabId: string, agentName: string, entries: any[], agentId?: string) => void): () => void
  // ─── Live MITM streaming (replaces by message.id) ────
  onStreamingEntry?(cb: (tabId: string, entry: any) => void): () => void
  /** Incremental text/thinking append between boundary snapshots (protocol>=1). */
  onStreamingDelta?(cb: (tabId: string, delta: StreamingTextDelta) => void): () => void
  /** Rate-limit / overload surfaced from the proxy while the CLI retries. */
  onStreamingStatus?(cb: (tabId: string, info: { code: number; retryAfterMs?: number }) => void): () => void
  // ─── JSONL Replay (after renderer reload) ────────────
  /** `tabId` replays just that session (a background tab refilling after memory
   *  eviction); omitted replays every open tab (renderer lost everything). */
  requestJsonlReplay(tabId?: string): void
  /** Report which tab the chat is actually SHOWING (the switch-sync gap signal). */
  reportBoundTab?(tabId: string): void
  /** Read backwards from an exclusive byte offset. Each view supplies its own
   *  archive range, omitted for live history. Offline reads use the live mirror. */
  loadOlderPage(tabId: string, beforePos: number, count: number, range?: HistoryRange): void
  /** Rows in file order. Empty pages may advance nextPos past skipped lines.
   *  An unavailable page can be retried at the same cursor. */
  onOlderPage(cb: (tabId: string, p: Partial<HistoryRange> & { beforePos: number; nextPos?: number; records: any[]; unavailable?: boolean }) => void): () => void
  /** Ask for the cached server index, including segments outside the live window. */
  requestBoundaries(tabId: string): void
  onBoundaries(cb: (tabId: string, p: { boundaries: { ts: string }[]; counts: number[] }) => void): () => void
  /** Load one archived compact segment by TIMESTAMP range [fromTs, toTs) from the
   *  server (empty toTs = to newest). Answer on `onSegmentPage`; the renderer
   *  REPLACES its window with these records. */
  loadSegment(tabId: string, fromTs: string, toTs: string): void
  selectSubagent(tabId: string, agentId: string | null): void
  onSegmentPage(cb: (tabId: string, p: { fromTs: string; toTs: string; records: any[] }) => void): () => void
  /** Chunked-download progress for the session transcript. */
  onJsonlDownloadProgress(cb: (tabId: string, p: { received: number; total: number }) => void): () => void
  onJsonlDownloadAllProgress(
    cb: (p: { fileIndex: number; fileTotal: number; conversationId: string; bytes: number; size: number }) => void,
  ): () => void
  // ─── JSONL Download ───────────────────────────────────
  commandAction(tabId: string, action: 'list' | 'stop' | 'output' | 'clear', id?: string): void
  onCommandsSnapshot(callback: (tabId: string, snapshot: import('@kamin/bridge-contracts/commands').CommandSnapshot) => void): () => void
  onCommandOutput(callback: (tabId: string, result: { id: string; output: string }) => void): () => void
  downloadJsonl(tabId: string, agentId?: string): Promise<{ success: boolean; filePath?: string; error?: string }>
  /** Bulk export: pick a folder, then download EVERY transcript tied to the
   *  current token into it, each pulled in byte-range batches. Progress rides
   *  onJsonlDownloadAllProgress. */
  downloadAllJsonl(): Promise<{
    success: boolean
    dir?: string
    count?: number
    error?: string
  }>
  /** Save the session diagnostic JSON to a user-chosen file (was clipboard-only:
   *  a big session's dump is megabytes, which the clipboard handles badly and a
   *  bug report can't carry). */
  saveSessionDiag(fileName: string, content: string): Promise<{ success: boolean; filePath?: string; error?: string }>
}
