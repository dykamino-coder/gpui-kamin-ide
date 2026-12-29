import type { ClientMessage } from '../session/client-frames.js'
// The shapes one MCP tool call runs with: the call a tab keeps while it runs,
// and the port to the host's tools, permission policy and views.
import type { McpOutcome } from './mcp-types.js'
import type { ToolCategory } from '@kamin/bridge-contracts/client-tools'
import type { HookOutcome } from '@kamin/bridge-contracts/hook-decision'
import type { ExtensionReview } from '@kamin/bridge-contracts/extension-review'

/** A cancellation signal (the runtime's AbortSignal fits). */
export interface CallSignal {
  readonly aborted: boolean
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

/** A cancellation source (the runtime's AbortController fits). */
export interface CallController {
  readonly signal: CallSignal
  abort(): void
}

/** The bounded tail of a running call's output, for the activity view. */
export interface CallOutput {
  push(chunk: string): void
  last(): string
}

export interface PendingMcpExecution {
  finishPermissionHook?: (ask: boolean, reason?: string) => void
  finishTaskHook?: (allowed: boolean, reason?: string) => void
  askedAt?: number
  taskHookMs?: number
  rendererSettled?: boolean
  preparation?: boolean
  toolName: string
  input: Record<string, unknown>
  taskOwner?: string | undefined
  executorId?: string | undefined
  controller?: CallController
  output?: CallOutput
}

export type PendingPermissionDecision<D extends string = string> = D | 'cancelled' | 'disconnected'

/** What a call's row shows; the host's activity view adds nothing it does not own. */
export interface McpActivityValue {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  timestamp: number
  status: 'pending' | 'completed' | 'denied' | 'failed'
  result?: unknown
  durationMs?: number
}

/** The host's tool policy and executor. */
export interface McpToolsPort {
  /** A protocol relay (resources, prompts): never a permission card. */
  catalogRelay(toolName: string): boolean
  /** The user's matching deny rule, which wins in every mode. */
  denyRule(toolName: string, input: Record<string, unknown>, cwd: string | undefined): string | null | undefined
  /** Why a tool is not offered in this session, if it is not. */
  unavailable(toolName: string, availableTools: readonly string[] | undefined): string | undefined
  /** The tool runner (loaded lazily by the host). */
  executor(): Promise<(toolName: string, input: Record<string, unknown>, options: McpExecuteOptions) => Promise<unknown>>
  /** A fresh output tail for a running call. */
  outputTail(): CallOutput
  /** Opt-in correlation diagnostics: never arguments or output. */
  diagnostic(phase: string, metadata: { requestId?: string; toolName?: string; durationMs?: number }): void
}

export interface McpExecuteOptions {
  tabId: string
  todos: unknown
  checkTaskChanges?: ((ids: string[], createdIds: string[]) => Promise<string | undefined>) | undefined
  availableTools: readonly string[] | undefined
  cwd: string | undefined
  signal: CallSignal
  resultByteLimit: number
  taskDeadlineMs: number | undefined
  shellOwner: string | undefined
  fileOwner: string
  fileChat: string
  afterRead?: ((commit: () => void) => void) | undefined
  serverSkillCatalog: boolean
  onProgress?: (() => void) | undefined
  onOutput: (chunk: string) => void
  /** Shows the person what the tool is about to do. In every permission mode. */
  askPerson: (review: ExtensionReview) => Promise<PermissionOutcome>
}

export type PermissionOutcome = { allowed: true } | { allowed: false; reason: string }

/** The host's permission policy for one tab. */
export interface McpPermissionPolicy {
  getToolCategory(toolName: string): ToolCategory
  checkPermission(toolName: string, input: Record<string, unknown>, acceptFileEdits?: boolean): 'allow' | 'deny' | 'ask'
  setSessionPermission(toolName: string, decision: 'allow' | 'deny'): void
}

/** A host view that takes `(channel, tabId, payload)` events (an Electron window's webContents fits). */
export interface McpView {
  webContents: { send(channel: string, ...args: unknown[]): void }
}

export interface McpCallCtx<D extends string = string> {
  window: McpView
  tabId: string
  todos?: unknown
  availableTools?: readonly string[] | undefined
  send: (msg: ClientMessage) => void
  reportDeliveryFailure: () => void
  deliverResult: (outcome: McpOutcome) => Promise<McpOutcome>
  pendingMcpCalls: Map<string, PendingMcpExecution>
  pendingPermissions: Map<string, (decision: PendingPermissionDecision<D>) => void>
  workingDirectory?: () => string | undefined
  conversationId?: string | null | undefined
  commandOwner?: () => string | undefined
  permissionMode: () => string
  permissionManager: McpPermissionPolicy
  denyMcp: (requestId: string, reason: string) => void
  registerCancellation?: (owner: string, id: string, cancel: () => void) => void
  /** Running command admission, output or removal changed the view. */
  commandsChanged?: () => void
  tools: McpToolsPort
  /** Runs a `hook:execute` frame on this host: the post hooks of a call (post-tool-hooks.ts). */
  runHook?: (frame: Record<string, unknown>) => Promise<HookOutcome & { durationMs?: number }>
}
