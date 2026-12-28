// What a SessionTab needs from its host that is not session logic: the local
// tools, shells, hooks, notices and storage. The application host supplies them
// (packages/host/main/ws/kaminide-tab.ts); every other decision of
// the tab is the library's.
import type { ShellSnapshot } from '@kamin/bridge-contracts/commands'
import type { AgentEngineInfo } from '@kamin/bridge-contracts/types'
import type { TabEventPublisher } from '@kamin/bridge-contracts/page-events'
import type { SessionSocket, SocketFactory } from '../transport/socket.js'
import type { IdentityChoice } from '../session/core-host.js'
import type { IdentityRecord } from '../session/identity.js'
import type { McpResultOptions } from '../session/mcp-results.js'
import type { HistorySocket, HistoryTodos } from './chat-history-store.js'
import type { CommandRow, TabCommands } from './commands.js'
import type { ClosingSocket } from './session-close.js'
import type { McpExecutorJournal } from './mcp-journal.js'
import type { WindowPort } from '../session/tab-ports.js'
import type { McpPermissionPolicy, McpToolsPort } from './mcp-pipeline-types.js'

/** A tab's session socket: the core's members, flow control for history pages
 *  and the listeners a closing session is still heard through. */
export type TabSocket = SessionSocket & HistorySocket & ClosingSocket & { readonly bufferedAmount: number }

/** The view a tab renders into: `(channel, tabId, payload)` events. */
export type TabView = WindowPort

/** The tool-call todo list of a session (TodoWrite), renewed for each new session. */
export interface TabTodos extends HistoryTodos {
  nextSession(): TabTodos
}

/** The result of a hook command, sent back as `hook:response`. */
/** What a hook run answers, as the server reads it in `hook:response`. */
export type HookResult = import('../session/client-frames-transfer.js').HookResponseFrame['result']

/** A notice choice the user makes in the host's own notice. */
export interface TabNotices {
  /** Offer the way out of a failing resume; `choose` runs the user's pick. */
  offerChoice(tabId: string, reason: IdentityChoice, choose: { startNew(): void; retry(): void }): void
  closeChoice(tabId: string): void
  /** A tool result the server never acknowledged: delivery stopped. */
  deliveryFailed(tabId: string): void
}

/** What the tab calls on its commands view. */
export type TabCommandsView = Pick<TabCommands<CommandRow, { id: string }>, 'needsServerList' | 'dispose' | 'action' | 'receiveFrame' | 'reset'>

export interface SessionTabPorts<S extends TabSocket = TabSocket, Skills extends readonly unknown[] = readonly unknown[]> {
  /** Opens a session socket. */
  socket: SocketFactory<S>
  /** A new session socket of `tabId` opened (the host's relays watch it). */
  opened?(socket: S, tabId: string): void
  /** Grows with every start of the host process: a page that outlived the old process
   *  takes the tabs of the new one. Replacement tabs of one process order after it. */
  generation: number
  /** This process replaced one that ended while its pages stayed. */
  respawned?: boolean
  /** Every identity decision, for the host's incident log. */
  recordIdentity?(tabId: string, entry: IdentityRecord): void
  notices: TabNotices
  /** The user's own commands (skills) for the /help card. */
  skills(view: TabView, tabId: string): Promise<Skills>
  helpCard(info: AgentEngineInfo, skills: Skills): string
  /** This tab's tool permission rules. */
  permissionRules(): McpPermissionPolicy
  /** The host's tools: executor, deny rules, catalog. */
  tools: McpToolsPort
  /** Run a server's hook command on the host (a throw answers it as a failed hook). */
  runHook(msg: Record<string, unknown>, cwd: string | undefined, tabId: string): Promise<HookResult>
  /** The durable task journal of tool calls. */
  journal(): McpExecutorJournal
  /** The session's todo list; `entries` reads its transcript when it resumes one. */
  todos(entries?: () => unknown[]): TabTodos
  /** The folder tools run in for a configured `cwd`. */
  workingDirectory(cwd: string | undefined): string | undefined
  /** The tab's local commands view. */
  commands(tabId: string, publish: TabEventPublisher, ask: () => void): TabCommandsView
  /** Local background shells of the tab. */
  shells: {
    prewarm(): Promise<void> | void
    snapshot(tabId: string, owner: string | undefined): ShellSnapshot[]
    stop(tabId: string, owner: string | undefined, id: string): void
    disposeAll(tabId: string): void
  }
  /** Publish the user's local components to the server (best effort). */
  refreshComponents(config: { serverUrl: string; token: string; cwd?: string | undefined }): Promise<void>
  /** Byte counting and opt-in diagnostics of the tool-result outbox. */
  results?: Partial<McpResultOptions>
}
