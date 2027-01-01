import type { FilePanelSelection } from './file-panel-state.js'
import type { PermissionState } from '@kamin/bridge-client/protocol'
import type { ConnectionState } from './connection-types.js'
import type { ConnectionRefusal } from './connection-types.js'
import type { AgentEngine } from './engine-types.js'
import type { CodexModelInfo } from './engine-types.js'
import type { ConnectionConfig } from './connection-types.js'

// Tab info for sidebar rendering
export type WorkspacePermissionMode = 'ask' | 'acceptEdits' | 'readOnly' | 'dontAsk' | 'bypassPermissions'

export interface TabInfo extends PermissionState {
  /** Session in the program's strip, independent of the tab and CLI session. */
  nativeSessionId?: string
  /** Restored chat that shows history but has no CLI attached until the user acts in it. */
  dormant?: boolean
  manuallyDisconnected?: boolean
  /** The chat waits for the person (a question, a plan, a permission), including on screen. */
  asks?: boolean
  /** Policy enforced by this tab's workspace host for incoming tool calls. */
  workspacePermission?: WorkspacePermissionMode
  /** Saved unified choice: its engine half is what a refused change retries. */
  permissionSelection?: import('./permission-policy.js').PermissionSelection
  /** A Console choice the engine has not run yet: neither layer has changed. */
  permissionPending?: boolean
  id: string
  cwd: string
  label: string // "#1", "#2", etc.
  folderName: string // basename(cwd) for grouping
  /** The chat's folder is not on this computer now, so its commands are refused.
   *  'away': its disk or share does not answer, so it may come back. */
  folderLost?: 'gone' | 'away'
  createdAt: string // ISO timestamp
  status: ConnectionState['status']
  /** Its own from the moment the chat is opened: another after a close or a restart. */
  connectionAuthority: string
  /** A digest of the address and token the chat runs under. */
  account?: string
  connectionAuthorityGeneration: number
  connectionAuthoritySequence: number
  connectionRevision: number
  /** The server's input budget for this chat (ConnectionState.inputBytes). */
  inputBytes?: number
  error?: string
  resumeNotFound?: boolean
  /** Mirrored from the tab's ConnectionState so the header can count down to a
   *  pending reconnect (see ConnectionStatusBadge). */
  nextRetryAt?: number
  retryAttempt?: number
  engineRefusal?: ConnectionState['engineRefusal']
  transportFailure?: ConnectionState['transportFailure']
  refusal?: ConnectionRefusal
  workspaceSyncFailed?: boolean
  workspaceSyncWait?: string
  effort?: string // current effort level (high, low, medium, default)
  model?: string // current model (opus, sonnet, haiku)
  /** The chat's agent (absent from older hosts → Claude). */
  engine?: AgentEngine
  /** The person picked this engine, and the chat has not moved to it yet. */
  goesTo?: { engine: AgentEngine; model?: string }
  sessionTitle?: string // auto-generated topic ("Fix auth bug")
  name?: string // what the program calls the chat: in its tabs, its list and over the chat
  conversationId?: string // CLI conversation UUID (for resume dedup)
  /** Older ids the server has explicitly continued in this open chat. */
  chatKey?: string
  continuedFrom?: string[]
  sessionId?: string // server-side PTY session ID
  settingsDir?: string // server-side settings directory path
  color?: string
  pinned?: boolean // user-pinned tab (persisted per-token)
}

export interface PersistedTabState {
  color?: string
  engine?: AgentEngine
  id: string
  title: string
  cwd: string
  conversationId?: string
  pinned: boolean
  order: number
  /** Position in the top TabsBar strip (linear, ignores folder grouping).
   *  -1 = not placed in strip order yet (fresh tab, falls to the end). */
  topOrder?: number
}

interface ReadingRow {
  key: string
  offset: number
}

export interface LayoutState {
  /** Incremental on write. The start reply contains the most recent choices. */
  reading?: {
    /** Host snapshot for asynchronous layout reads. Never persisted. */
    owners?: { id: string; conversationId?: string }[]
    places?: [string, {
      changedAt?: number
      scrollTop: number
      atBottom: boolean
      /** `span`: from the row's position in the transcript to that of a row a screen below. */
      anchor?: (ReadingRow & { below?: ReadingRow[]; span?: [from: number, before: number] }) | null
    }][]
    steps?: [string, boolean][]
  }
  sidebarWidth?: number
  sidebarWidthRatio?: number
  filePanelVisible?: boolean
  filePanelWidth?: number
  filePanelWidthRatio?: number
  filePanelBottomVisible?: boolean
  filePanelSplit?: number
  /** How a turn's intermediate steps show (signals/turn-steps.ts). */
  turnSteps?: 'folded' | 'expanded'
  /** Messages carry the open file and the selected lines. */
  attachActiveFile?: boolean
  engineModelNames?: Partial<Record<AgentEngine, readonly Pick<CodexModelInfo, 'id' | 'model' | 'displayName' | 'efforts'>[]>>
}

/** What the page of one chat is for, also before the chat has a tab. `front`:
 *  it is the chat the program is in. */
export interface OnePage { name: string; front: boolean }

/** A page's start in one reply: the reads that gate its first screen. */
export interface StartState {
  one?: OnePage
  /** Снимок для первого кадра Zen, до чтения истории и следующих событий. */
  editor?: { tabId: string; selection: FilePanelSelection | null }
  layout?: LayoutState
  config: ConnectionConfig
  tabs: TabInfo[]
  /** Saved pins and order; null when they could not be read. */
  persisted: PersistedTabState[] | null
  activeTabId: string | null
  /** The tabs with a turn under way. Missing from an older host. */
  working?: string[]
  /** The number of the switch that made it active, as `tab:switched` carries
   *  it: a page kept across a folder change orders the reply with the switches
   *  it has seen. Missing from an older host. */
  activeSwitch?: { seq: number; generation: number; receipt?: { choice: number } }
  /** The chat's tab whose history the host sends right behind this reply:
   *  the page does not ask for it again. */
  replayingTabId?: string | null
}
