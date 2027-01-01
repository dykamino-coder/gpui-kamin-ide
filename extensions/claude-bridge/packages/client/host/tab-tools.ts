// The tool calls the server sends to a chat tab: they run with the host's
// tools, and each outcome is kept until the server has it.
import type { PermissionDecision } from '@kamin/bridge-contracts/types'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { McpResultOutbox, MCP_RESULT_LIMITS, type McpOutcome } from '../session/mcp-results.js'
import type { ClientMessage } from '../session/client-frames.js'
import { writeFrame } from '../transport/frames.js'
import { SOCKET_OPEN } from '../transport/socket.js'
import { CommandReporter } from './command-reporter.js'
import { TabMcpCalls } from './mcp-calls.js'
import { handleMcpCall } from './mcp-pipeline.js'
import type { McpCallCtx, McpPermissionPolicy, PendingMcpExecution } from './mcp-pipeline-types.js'
import { McpTaskExecutor } from './mcp-task-executor.js'
import type { McpCallsPort } from './mcp-types.js'
import type { FrameOf } from './server-frame-types.js'
import type { HookResult } from './session-tab-ports.js'
import { commandSnapshot, mcpActivity } from './tab-command-events.js'
import type { TabToolCatalog } from './tab-hooks.js'
import type { TabSession } from './tab-session.js'
import { errorText } from '@kamin/bridge-contracts/error-text'

type McpCall = Parameters<typeof handleMcpCall>[1]

export class TabTools {
  /** The calls of the session, until each outcome is delivered (@kamin/bridge-client). */
  readonly mcp: TabMcpCalls<PendingMcpExecution, McpOutcome, PermissionDecision>
  readonly results: McpResultOutbox<McpOutcome>
  /** This tab's tool permission rules. */
  readonly rules: McpPermissionPolicy
  readonly reporter: CommandReporter
  /** What the host could execute when this session started. */
  catalog: TabToolCatalog['current']
  private executor: McpTaskExecutor | undefined

  constructor(private readonly tab: TabSession) {
    const { ports } = tab
    this.rules = ports.permissionRules()
    this.results = new McpResultOutbox((frame, bytes) => {
      const { ws } = tab
      if (ws?.readyState !== SOCKET_OPEN || ws.bufferedAmount + bytes > MCP_RESULT_LIMITS.frameBytes) return false
      writeFrame(ws, frame)
      return true
    }, ports.results)
    this.mcp = new TabMcpCalls(this.callsPort())
    this.reporter = new CommandReporter(
      () => (!tab.disposed && tab.connection.authenticated ? tab.connection.state.sessionId : undefined),
      () => commandSnapshot(this.mcp.calls, this.mcp.owner, this.shells(), this.mcp.permissions),
      (report) => tab.send({ type: 'commands:report', report }),
    )
  }

  shells() {
    return this.tab.ports.shells.snapshot(this.tab.tabId, this.mcp.owner)
  }

  respond(requestId: string, result: unknown): void {
    if (this.mcp.claimRendererReply(requestId)) void this.mcp.deliver({ type: 'mcp:response', requestId, result })
  }

  deny(requestId: string, reason: string): void {
    if (this.mcp.claimRendererReply(requestId)) void this.mcp.deliver({ type: 'mcp:denied', requestId, reason })
  }

  /** Run a call of the server. A list of the chat's skills is taken after the
   *  user's components are published, and only for the chat that asked. */
  call(msg: McpCall & { toolName?: unknown }): void {
    if (msg.toolName !== 'ListWorkspaceSkills') return void handleMcpCall(this.callContext(), msg)
    const { tab } = this
    const { config } = tab
    const conversation = tab.identity.conversationId
    const session = this.mcp.sessionId
    void handleMcpCall(this.callContext(), msg, async () => {
      // An initial conversation id may arrive during publication.
      const changed = () => tab.disposed || tab.config !== config || this.mcp.sessionId !== session ||
        (conversation !== null && tab.identity.conversationId !== conversation)
      if (changed()) throw new Error('Conversation changed before publishing components')
      // Freshness is best effort: a failed publication lists the current snapshot.
      await tab.ports.refreshComponents(config)
        .catch((error) => console.warn('[sync] Component publication failed before listing skills', String(error)))
      if (changed()) throw new Error('Conversation changed while publishing components')
    })
  }

  /** Run a server's hook command on the host; a failure answers as a failed hook. */
  async hook(msg: FrameOf<'hook:execute'>, reply: (frame: ClientMessage) => void): Promise<void> {
    let result: HookResult
    try {
      result = await this.runHook(msg)
    } catch (err) {
      result = { stdout: '', stderr: errorText(err), exitCode: 1, outcome: 'error', durationMs: 0 }
    }
    reply({ type: 'hook:response', requestId: msg.requestId, result })
  }

  callContext(): McpCallCtx<PermissionDecision> {
    const { tab, mcp } = this
    return {
      tools: tab.ports.tools,
      workingDirectory: () => this.folder(),
      conversationId: tab.identity.conversationId,
      commandOwner: () => mcp.owner,
      commandsChanged: () => this.reporter.changed(),
      todos: tab.todos,
      availableTools: this.catalog?.tools,
      window: tab.window,
      tabId: tab.tabId,
      send: (frame) => tab.send(frame),
      reportDeliveryFailure: () => this.deliveryFailed(),
      deliverResult: (outcome) => mcp.queue(outcome),
      registerCancellation: (owner, id, cancel) => this.tasks.attachCancellation(owner, id, cancel),
      pendingMcpCalls: mcp.calls,
      pendingPermissions: mcp.permissions,
      runHook: (frame) => this.runHook(frame),
      permissionMode: () => tab.permissions.permissionMode,
      permissionManager: this.rules,
      denyMcp: (requestId, reason) => void mcp.deliver({ type: 'mcp:denied', requestId, reason }),
    }
  }

  /** What TabMcpCalls needs from this tab: the socket, the executor journal, the tools and the activity view. */
  private callsPort(): McpCallsPort<PendingMcpExecution, McpOutcome> {
    const { tab } = this
    const { shells } = tab.ports
    return {
      send: (frame) => tab.send(frame),
      sendNow: (frame) => {
        if (!tab.ws || tab.ws.readyState !== SOCKET_OPEN) return false
        writeFrame(tab.ws, frame)
        return true
      },
      socket: () => tab.ws,
      authenticated: () => tab.connection.authenticated,
      hibernating: () => tab.hibernating,
      results: this.results,
      executor: () => this.tasks,
      existingExecutor: () => this.executor,
      announce: () => this.mcp.announce(),
      run: (offer) => handleMcpCall(this.callContext(), offer as McpCall),
      activity: (id, call, ending) => emitPageEvent(tab.window.webContents, 'mcp-activity', tab.tabId, mcpActivity(id, call, ending)),
      commandsChanged: () => this.reporter.changed(),
      deliveryFailed: () => this.deliveryFailed(),
      nextSession: () => tab.renewTodos(),
      shells: {
        snapshot: (owner) => shells.snapshot(tab.tabId, owner),
        stop: (owner, id) => shells.stop(tab.tabId, owner, id),
      },
      warn: (message, error) => console.warn(message, error),
    }
  }

  private get tasks(): McpTaskExecutor {
    return (this.executor ??= new McpTaskExecutor(this.tab.ports.journal()))
  }

  private runHook(msg: Record<string, unknown>): Promise<HookResult> {
    return this.tab.ports.runHook(msg, this.folder(), this.tab.tabId)
  }

  private folder(): string | undefined {
    return this.tab.ports.workingDirectory(this.tab.config.cwd)
  }

  private deliveryFailed(): void {
    this.tab.ports.notices.deliveryFailed(this.tab.tabId)
  }
}
