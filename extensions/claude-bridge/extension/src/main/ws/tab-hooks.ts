// What a host lets its tabs tell it, and what it supplies to every tab: one
// object per host (the tab manager's), passed to each ConnectionManager.
// Fields are set by the host's wiring (bridge-host, core-ipc, ipc/sessions,
// sessions-bridge, the workspace runtime); unset hooks are skipped.
import type { AgentEngine, AgentEngineInfo, ConnectionState, WorkspacePermissionMode } from '../../shared/types'
import { KNOWN_ENGINES } from '../../shared/types'
import type { HostToolCatalog } from '../mcp/host-declaration'
import type { ConnectionManager } from './connection-manager'

export class TabHooks {
  /** The registered engines as the server last described them (agent:preferences). */
  engines: readonly AgentEngineInfo[] = KNOWN_ENGINES
  // Keep server ids intact across replay. Tab metadata can change between requests.
  lastTree: unknown[] | null = null
  enrichTree: ((tree: unknown[]) => unknown[]) | null = null
  currentTree(): unknown[] | null {
    return this.lastTree && this.enrichTree ? this.enrichTree(this.lastTree) : this.lastTree
  }
  onWorkspacePermission: ((tabId: string, mode: WorkspacePermissionMode) => void) | null = null
  onSessionInfo: ((tabId: string, effort?: string, model?: string) => void) | null = null
  // The server told this tab the user's main agent (agent:preferences).
  onAgentPreferences: ((tabId: string, engine: AgentEngine) => void) | null = null
  // Optional callback when session title arrives from server
  onSessionTitle: ((tabId: string, title: string) => void) | null = null
  // When conversationId is discovered (session saving); `continues`: the identity of this chat it takes over
  onConversationId: ((tabId: string, conversationId: string | null, continues?: string) => void) | null = null
  // A conversation the server started in this tab while the tab kept its own
  // identity (INC-2026-0070 hold): record it in history without rebinding the tab.
  onDetachedConversation: ((tabId: string, conversationId: string) => void) | null = null
  // Optional callback when session is authenticated — used to send external tool schemas
  onAuthenticated: ((connection: ConnectionManager) => void) | null = null
  // Optional callback to get external MCP tool schemas for session:create
  getExternalToolSchemas:
    | (() => Array<{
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
  hostTools?: HostToolCatalog
  // Notification hooks — fired so main/index.ts can spawn background-toast
  // mini-windows when the user is not looking at the main window.
  onElicitationRequest:
    ((tabId: string, payload: { requestId: string; toolName: string; message: string }) => void) | null = null
  onElicitationResolved: ((tabId: string, requestId: string) => void) | null = null
  onSessionIdle: ((tabId: string, title: string) => void) | null = null
  // VSIX: per-tab connection status + working state → mirrored onto the owning
  // KaminIDE session's metadata (status dot) by SessionsBridge.
  onStatus: ((tabId: string, status: ConnectionState['status']) => void) | null = null
  onActivity: ((tabId: string, working: boolean, hookDriven: boolean) => void) | null = null
}
