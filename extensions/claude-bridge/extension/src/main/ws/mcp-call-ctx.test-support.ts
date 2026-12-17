// Test support: one MCP tool call through the library with KaminIDE's tools by
// default, for the pipeline tests that drive it without a whole tab.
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
import type { PermissionDecision } from '@kamin/bridge-host/shared/types'
import type { McpOutcome } from '@kamin/bridge-client/host'
import type { ClientMessage, ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import type { ToolCallContext } from '@kamin/bridge-host/main/mcp/tool-context'
import type { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'
import type { PermissionMode } from '@kamin/bridge-client/host/session-tab'
import { hostTools } from '@kamin/bridge-host/main/ws/host-tools'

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
