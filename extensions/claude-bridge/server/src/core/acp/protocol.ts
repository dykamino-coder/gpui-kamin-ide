// ============================================================================
// Agent Client Protocol (ACP) v1 — the wire subset Bridge speaks, as published
// at agentclientprotocol.com/protocol (read 2026-11-30): JSON-RPC 2.0 frames,
// one per `\n`-terminated UTF-8 line on the agent's stdin/stdout; stderr is
// the agent's log. Shapes are the protocol's own; nothing here is specific to
// one agent. Fields Bridge does not read are left to the index signatures so a
// newer agent's additions pass through untouched.
// ============================================================================

/** The only major version this client implements. */
export const ACP_PROTOCOL_VERSION = 1

/** The error an agent answers while it has no credentials (`auth_required`). */
export const ACP_AUTH_REQUIRED = -32000
/** The session id the request named does not exist. */
export const ACP_RESOURCE_NOT_FOUND = -32002

export const ACP_AGENT_METHODS = {
  initialize: 'initialize',
  sessionNew: 'session/new',
  sessionLoad: 'session/load',
  sessionPrompt: 'session/prompt',
  sessionCancel: 'session/cancel',
} as const

export const ACP_CLIENT_METHODS = {
  sessionUpdate: 'session/update',
  requestPermission: 'session/request_permission',
  fsReadTextFile: 'fs/read_text_file',
  fsWriteTextFile: 'fs/write_text_file',
} as const

export interface Implementation {
  name: string
  title?: string
  version: string
}

export interface ClientCapabilities {
  fs: { readTextFile: boolean; writeTextFile: boolean }
  terminal: boolean
}

export interface InitializeParams {
  protocolVersion: number
  clientCapabilities: ClientCapabilities
  clientInfo: Implementation
}

export interface AuthMethod {
  id: string
  name?: string
  description?: string | null
  /** `agent` (absent) or `terminal`: the latter is a launch with extra args. */
  type?: string
  [key: string]: unknown
}

export interface AgentCapabilitiesWire {
  loadSession?: boolean
  promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean }
  mcpCapabilities?: { http?: boolean; sse?: boolean }
  [key: string]: unknown
}

export interface InitializeResponse {
  protocolVersion: number
  agentCapabilities?: AgentCapabilitiesWire
  agentInfo?: Implementation
  authMethods?: AuthMethod[]
}

export interface EnvVariable {
  name: string
  value: string
}

export type McpServer =
  | { name: string; command: string; args: string[]; env: EnvVariable[] }
  | { type: 'http'; name: string; url: string; headers: EnvVariable[] }
  | { type: 'sse'; name: string; url: string; headers: EnvVariable[] }

export type ContentBlock =
  | { type: 'text'; text: string; [key: string]: unknown }
  | { type: 'image'; data: string; mimeType: string; uri?: string; [key: string]: unknown }
  | { type: 'audio'; data: string; mimeType: string; [key: string]: unknown }
  | { type: 'resource_link'; uri: string; name: string; [key: string]: unknown }
  | { type: 'resource'; resource: Record<string, unknown>; [key: string]: unknown }

export interface NewSessionParams {
  cwd: string
  mcpServers: McpServer[]
}

export interface NewSessionResponse {
  sessionId: string
  [key: string]: unknown
}

export interface LoadSessionParams extends NewSessionParams {
  sessionId: string
}

export interface PromptParams {
  sessionId: string
  prompt: ContentBlock[]
}

/** Known values; an agent may send a newer one, which is passed through. */
export type StopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | (string & {})

export interface PromptResponse {
  stopReason: StopReason
  [key: string]: unknown
}

export interface SessionNotification {
  sessionId: string
  update: { sessionUpdate: string; [key: string]: unknown }
}

export type PermissionOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | (string & {})

export interface PermissionOption {
  optionId: string
  name: string
  kind: PermissionOptionKind
}

export interface RequestPermissionParams {
  sessionId: string
  toolCall: { toolCallId: string; [key: string]: unknown }
  options: PermissionOption[]
}

export type PermissionOutcome = { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' }

export interface RequestPermissionResponse {
  outcome: PermissionOutcome
}
