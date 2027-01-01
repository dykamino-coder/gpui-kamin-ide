// What a host lets its tabs tell it, and what it supplies to every tab: one
// object per host (the tab manager's), passed to each SessionTab.
// Fields are set by the host's wiring (in KaminIDE: bridge-host, core-ipc,
// ipc/sessions, sessions-bridge, the workspace runtime); unset hooks are skipped.
import type { AgentEngine, AgentEngineInfo, ConnectionState, WorkspacePermissionMode } from '@kamin/bridge-contracts/types'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/types'
import type { SentRecord } from '../session/sent-record.js'

/** What a host can execute (built-in tools, platform, place), as it declares it at session start. */
export interface TabToolCatalog {
  /** The declaration, once discovered. */
  readonly current: { tools?: readonly string[] } | undefined
  /** Start (or join) the discovery; undefined once it is done. */
  prepare(): Promise<void> | undefined
}

/** The tab a hook was told about (its public side). */
export interface HookTab {
  getTabId(): string
}

export class TabHooks<Tab extends HookTab = HookTab> {
  /** The registered engines as the server last described them (agent:preferences). */
  engines: readonly AgentEngineInfo[] = KNOWN_ENGINES
  /** A host-generated message follows the same journal as a page submission. */
  submitMessage?: (tab: string, text: string, id: string, accepted?: () => void, mode?: string) => Promise<boolean>
  /** Runs what one server frame changes. Its parts (the chat's identity, engine and model)
   *  reach the hooks below one by one: a host tells its views once `act` is over. */
  oneStep?: (act: () => void) => void
  onWorkspacePermission: ((tabId: string, mode: WorkspacePermissionMode) => void) | null = null
  onSessionInfo: ((tabId: string, effort?: string | null, model?: string | null) => void) | null = null
  // The server told this tab the user's main agent (agent:preferences).
  onAgentPreferences: ((tabId: string, engine: AgentEngine) => void) | null = null
  /** The person picked a model: messages still held for the chat go to its engine. */
  enginePicked?: (tabId: string) => void
  /** The chat's session runs the engine it goes to. */
  engineSettled?: (tabId: string) => void
  /** An explicit close can ask for proof that the terminal never took queued ids. */
  closingQueue?: (tab: string, session: string) => ((ids: readonly string[]) => void) | undefined
  // Optional callback when session title arrives from server
  onSessionTitle: ((tabId: string, title: string) => void) | null = null
  // When conversationId is discovered (session saving); `continues`: the identity of this chat it takes over
  onConversationId: ((tabId: string, conversationId: string | null, continues?: string) => void) | null = null
  // A conversation the server started in this tab while the tab kept its own
  // identity (INC-2026-0070 hold): record it in history without rebinding the tab.
  onDetachedConversation: ((tabId: string, conversationId: string) => void) | null = null
  // Optional callback when session is authenticated — used to send external tool schemas
  // Declared method-style: the tab passes itself, so a host's hooks typed for its
  // own tab subclass stay assignable where the library holds them as the base tab.
  onAuthenticated: { hook(connection: Tab): void }['hook'] | null = null
  // Optional callback to get external MCP tool schemas for session:create, for a chat with this folder
  getExternalToolSchemas:
    | ((cwd?: string) => Array<{
        name: string
        description: string
        inputSchema: Record<string, unknown>
      }>)
    | null = null
  // The user's standing instructions for the current token. Read at session
  // start (create AND resume — a resume respawns the CLI, so it must carry them
  // too) and APPENDED server-side to the technical system prompt. A hook rather
  // than a config field so an edit applies to the next session without
  // rebuilding the connection.
  getBasePrompt: ((cwd?: string) => string) | null = null
  // Optional gate resolved once the external MCP servers have settled (connected
  // or failed), bounded so a hung server can't stall session start. Awaited
  // BEFORE session:create/resume so the CLI's initial context already carries the
  // full external tool set — otherwise stdio servers finish connecting a few
  // seconds AFTER the session prompt is built, push the tool count past the CLI's
  // deferred-tools threshold, and the CLI yanks already-active tools out of the
  // set mid-turn (a `deferred_tools_delta` the model reads as "Read disconnected").
  // Resolves instantly once the initial discovery is done, so only the first
  // session after a cold launch pays the wait.
  whenExternalToolsReady: (() => Promise<void>) | null = null
  // What this host can execute (built-in tools, platform, place). Sent with
  // session:create/resume so the server serves exactly these tools and words
  // its instructions for this host; unset → the server's legacy full set.
  hostTools?: TabToolCatalog
  // Notification hooks — fired so the host can show background toasts when
  // the user is not looking at the main window.
  onElicitationRequest:
    ((tabId: string, payload: { requestId: string; toolName: string; message: string }) => void) | null = null
  onElicitationResolved: ((tabId: string, requestId: string) => void) | null = null
  onSessionIdle: ((tabId: string, title: string) => void) | null = null
  // Per-tab connection status + working state, mirrored onto the host's own
  // session metadata (in KaminIDE: the status dot, by SessionsBridge).
  onStatus: ((tabId: string, status: ConnectionState['status']) => void) | null = null
  // A tab off screen reconnected to a server that no longer runs its session.
  // The tab closed its socket: the host marks it dormant until the user acts in it.
  onNotRunning: ((tabId: string) => void) | null = null
  /** The host still holds a message of this chat, or waits to hear what became of one: it must connect. */
  messageWaits?: (tabId: string) => boolean
  /** The person disconnected this chat: it is shown, and gets no session before they act in it. */
  staysDisconnected?: (tabId: string) => boolean
  /** Transcript rows of a tab off screen: no page is sent them, the host still learns from them. */
  withheldRows?: (tabId: string, rows: readonly SentRecord[]) => void
  onActivity: ((tabId: string, working: boolean, hookDriven: boolean) => void) | null = null
  // A card of the chat waits for the person, who does not see it; false: no more.
  onAsking: ((tabId: string, asks: boolean) => void) | null = null
}
