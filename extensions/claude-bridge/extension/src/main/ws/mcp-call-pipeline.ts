// This host's side of one MCP tool call (@kamin/bridge-client/host runs it):
// the window, the tool executor, the deny rules and the hook runner.
import type { BrowserWindow } from '@kaminide/host-compat'
import {
  callTiming,
  cancelMcpCall as cancelHostCall,
  checkToolPermission as checkHostPermission,
  handleMcpCall as runHostCall,
  outcomeActivity,
  withUserWait,
  type McpCallCtx as HostCallCtx,
  type McpToolsPort,
  type PendingMcpExecution,
  type PendingPermissionDecision as HostDecision,
  type PermissionOutcome,
} from '@kamin/bridge-client/host'
import type { PermissionDecision } from '../../shared/types'
import { OutputTail, PREVIEW_LIMIT } from '../mcp/tools/shell-output-tail'
import { mcpDiagnostic } from '@kamin/bridge-client/node'
import type { McpOutcome } from '@kamin/bridge-client/host'
import type { ClientMessage, ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import type { ToolCallContext } from '../mcp/tool-context'
import type { PermissionManager } from '../mcp/permission-manager'
import { isCatalogRelay, unavailableClientTool } from '../mcp/host-declaration'
import type { PermissionMode } from './kaminide-tab'
import { findMatchingUserDenyRule } from '../mcp/user-deny-rules'

export { callTiming, outcomeActivity, withUserWait, type PendingMcpExecution, type PermissionOutcome }

export type PendingPermissionDecision = HostDecision<PermissionDecision>

export interface McpCallCtx extends Pick<ToolCallContext, 'todos' | 'availableTools'> {
  window: BrowserWindow
  tabId: string
  send: (msg: ClientMessage) => void
  reportDeliveryFailure: () => void
  deliverResult: (outcome: McpOutcome) => Promise<McpOutcome>
  pendingMcpCalls: Map<string, PendingMcpExecution>
  pendingPermissions: Map<string, (decision: PendingPermissionDecision) => void>
  workingDirectory?: () => string | undefined
  commandOwner?: () => string | undefined
  permissionMode: () => PermissionMode
  permissionManager: PermissionManager
  denyMcp: (requestId: string, reason: string) => void
  registerCancellation?: (owner: string, id: string, cancel: () => void) => void
  /** This host's tools unless a caller gives its own. */
  tools?: McpToolsPort
}

/** The KaminIDE tools: the MCP executor (loaded on first call), deny rules and the shared tool catalog. */
export const hostTools: McpToolsPort = {
  catalogRelay: isCatalogRelay,
  denyRule: findMatchingUserDenyRule,
  unavailable: unavailableClientTool,
  executor: async () => {
    const { executeTool } = await import('../mcp/executor')
    return (toolName, input, options) => executeTool(toolName, input, options as Parameters<typeof executeTool>[2])
  },
  outputTail: () => new OutputTail(PREVIEW_LIMIT),
  diagnostic: mcpDiagnostic,
}

/** The library's view of this context; it reads the caller's object live. */
function host(ctx: McpCallCtx): HostCallCtx<PermissionDecision> {
  ctx.tools ??= hostTools
  return ctx as unknown as HostCallCtx<PermissionDecision>
}

export function cancelMcpCall(ctx: McpCallCtx, requestId: string, taskOwner?: string): void {
  cancelHostCall(host(ctx), requestId, taskOwner)
}

/** Preserve who denied a call; lifecycle cancellation is not a user response. */
export function checkToolPermission(
  ctx: McpCallCtx, requestId: string, toolName: string, input: Record<string, unknown>, permissionHook = false,
): PermissionOutcome | Promise<PermissionOutcome> {
  return checkHostPermission(host(ctx), requestId, toolName, input, permissionHook)
}

/** Handle incoming MCP tool call from server (see the library's handleMcpCall). */
export function handleMcpCall(
  ctx: McpCallCtx,
  msg: Omit<Extract<ServerMessage, { type: 'mcp:call' }>, 'type'>,
  publishSkills?: () => Promise<void>,
): Promise<void> {
  return runHostCall(host(ctx), msg, publishSkills)
}
