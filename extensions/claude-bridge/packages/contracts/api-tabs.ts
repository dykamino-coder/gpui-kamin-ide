import type { ConnectionConfig, ConnectionState } from './connection-types.js'
import type { OnePage, PersistedTabState, StartState, TabInfo } from './tab-types.js'

/** Tabs and the connection of each tab to its Bridge session. */
export interface TabsApi {
  // ─── Tabs ──────────────────────────────────────────────
  createTab(config: ConnectionConfig & { backgroundDraft?: boolean }): Promise<string>
  closeTab(tabId: string): void
  disconnectTab(tabId: string): void
  reconnectTab(tabId: string): void
  chooseNewConversation(tabId: string): void
  retryStoredConversation(tabId: string): void
  /** VSIX-only: ask the CLI to regenerate this session's AI title from chat. */
  regenerateTitle(tabId: string): void
  switchTab(tabId: string, request?: string): void
  listTabs(): Promise<TabInfo[]>
  /** The host's whole tab list with its revision (absent on an older host). */
  listTabSnapshot?(): Promise<{ revision: number; generation?: number; tabs: TabInfo[] }>
  getActiveTab(): Promise<string | null>
  onTabCreated(callback: (tab: TabInfo) => void): () => void
  onTabClosed(callback: (tabId: string) => void): () => void
  onTabSwitched(callback: (tabId: string | null, sequence?: number, generation?: number, receipt?: { choice?: number; request?: string }) => void): () => void
  /** `revision`: the host's list revision (tab:list-snapshot numbers the same list);
   *  `generation` orders the lists of a restarted host after those of the old one. */
  /** For a page of one chat: the chat it stands for has changed its place. */
  onOnePage(callback: (one: OnePage) => void): () => void
  onTabListChanged(callback: (tabs: TabInfo[], revision?: number, generation?: number) => void): () => void
  saveTabsState(tabs: PersistedTabState[]): Promise<{ ok: boolean; error?: string }>
  restoreTabsState(): Promise<PersistedTabState[]>
  /** What a page needs to draw its first screen, in one reply (absent on an older host). */
  getStartState?(): Promise<StartState>
  // ─── Connection (legacy, for settings panel) ──────────
  connect(config: ConnectionConfig): void
  disconnect(): void
  getConnectionState(): Promise<ConnectionState>
  onConnectionStateChange(callback: (tabId: string, state: ConnectionState) => void): () => void
}
