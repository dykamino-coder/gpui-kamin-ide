// ============================================================================
// Codex app-server protocol — the subset Bridge speaks.
//
// Hand-copied from `codex app-server generate-ts --experimental` of
// codex-cli 0.174.0, checked against 0.177.3. Only the shapes Bridge
// reads or sends are mirrored; unknown fields are tolerated everywhere because
// the API is experimental and grows between releases. When the pinned version
// changes, regenerate the types and re-check these definitions and the
// recorded fixtures under ./fixtures.
// 0.170.0 → 0.174.0 preserves the request/response fields Bridge uses.
// `currentTime/read` was removed (Bridge already rejected it). New thread search,
// realtime and provider methods are unused; MCP environment identifiers and
// account update reasons are ignored by the existing tolerant readers.
// ============================================================================

export type RequestId = string | number

export interface ClientInfo {
  name: string
  title: string | null
  version: string
}

export interface InitializeCapabilities {
  experimentalApi: boolean
  requestAttestation: boolean
  optOutNotificationMethods?: string[] | null
}

export interface InitializeParams {
  clientInfo: ClientInfo
  capabilities: InitializeCapabilities | null
}

export interface InitializeResponse {
  userAgent?: string
  codexHome?: string
  platformFamily?: string
  platformOs?: string
}

export type TextElement = Record<string, unknown>
export type UserInput = { type: 'text'; text: string; text_elements: TextElement[] } | { type: 'image'; url: string }

export const textInput = (text: string): UserInput[] => [{ type: 'text', text, text_elements: [] }]

export type AskForApproval = 'untrusted' | 'on-request' | 'never'
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type SandboxPolicy =
  | { type: 'readOnly'; networkAccess: boolean }
  | { type: 'dangerFullAccess' }
  | { type: 'externalSandbox'; networkAccess: 'enabled' | 'restricted' }
  | {
      type: 'workspaceWrite'
      writableRoots: string[]
      networkAccess: boolean
      excludeTmpdirEnvVar: boolean
      excludeSlashTmp: boolean
    }
/** Open string: the catalog decides which efforts a model accepts. */
export type ReasoningEffort = string

export interface Thread {
  id: string
  model: string | null
  cwd: string
  path: string | null
  name?: string | null
  [key: string]: unknown
}

export interface ThreadStartResponse {
  thread: Thread
  model: string
  modelProvider: string
  reasoningEffort: ReasoningEffort | null
  [key: string]: unknown
}

export type TurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress'

export interface TurnError {
  message: string
  codexErrorInfo: unknown
  additionalDetails: string | null
}

export interface Turn {
  id: string
  status: TurnStatus
  error: TurnError | null
  durationMs: number | null
  [key: string]: unknown
}

export interface TurnStartResponse {
  turn: Turn
}

export interface TurnSteerResponse {
  turnId: string
}

export interface TokenUsageBreakdown {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}

export type McpToolCallStatus = 'inProgress' | 'completed' | 'failed'
export type DynamicToolCallStatus = 'inProgress' | 'completed' | 'failed'

/** Items Bridge renders; any other `type` is surfaced as unsupported. */
export type ThreadItem =
  | {
      type: 'userMessage'
      id: string
      clientId: string | null
      content: Array<{ type: string; text?: string; url?: string; path?: string; name?: string }>
    }
  | { type: 'agentMessage'; id: string; text: string; phase: string | null }
  | { type: 'reasoning'; id: string; summary: string[]; content: string[] }
  | {
      type: 'mcpToolCall'
      id: string
      server: string
      tool: string
      status: McpToolCallStatus
      arguments: unknown
      result: { content: unknown[]; structuredContent: unknown } | null
      error: { message: string } | null
      durationMs: number | null
    }
  | {
      type: 'dynamicToolCall'
      id: string
      namespace: string | null
      tool: string
      arguments: unknown
      status: DynamicToolCallStatus
      contentItems: Array<{ type: string; text?: string; imageUrl?: string }> | null
      success: boolean | null
      durationMs: number | null
    }
  | {
      type: 'commandExecution'
      id: string
      command: string
      status: string
      aggregatedOutput: string | null
      exitCode: number | null
      durationMs: number | null
    }
  | { type: 'fileChange'; id: string; changes: unknown[]; status: string }
  | { type: 'contextCompaction'; id: string }
  | { type: string; id?: string; [key: string]: unknown }

export interface ItemNotification {
  item: ThreadItem
  threadId: string
  turnId: string
  startedAtMs?: number
  completedAtMs?: number
}
