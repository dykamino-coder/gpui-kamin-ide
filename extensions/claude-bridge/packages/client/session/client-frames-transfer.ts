// Client frames of the session socket that move data rather than steer the
// session: transcript downloads, sync and archived segments, external MCP
// registrations, hook results and the engine/model requests of the selector.
import type { ToolDefinition } from './session-create-message.js'
import type { AgentEngine } from './engine-description.js'

/** One MCP server's start (contracts mcp-types.ts re-exports it): the last stage it reached, and on a failure the reason. */
export interface McpServerStart {
  id: string
  name: string
  pluginId?: string
  /** spawn → initialize → tools → ready; a failure names the stage it stopped in. */
  stage: 'spawn' | 'initialize' | 'tools' | 'ready'
  ok: boolean
  reason?: string
  tools: number
}

export interface ExternalResourceDefinition {
  uri: string
  name: string
  description?: string
  mimeType?: string
  serverId: string
  rawUri: string
}

export interface ExternalResourceTemplateDefinition {
  uriTemplate: string
  name: string
  description?: string
  mimeType?: string
  serverId: string
  rawUriTemplate: string
}

export interface ExternalPromptDefinition {
  name: string
  description?: string
  arguments?: unknown[]
  serverId: string
  rawName: string
}

/** External MCP tools the client registers with the server session. */
export interface RegisterExternalToolsFrame {
  type: 'mcp:register-external-tools'
  tools: ToolDefinition[]
  /** How far each of the client's MCP servers got in starting, and why it stopped there. */
  servers?: McpServerStart[]
}


export interface RegisterExternalContentFrame {
  type: 'mcp:register-external-content'
  resources: ExternalResourceDefinition[]
  resourceTemplates: ExternalResourceTemplateDefinition[]
  prompts: ExternalPromptDefinition[]
}

/** Raw transcript download (the main chat, or one sub-agent). */
export interface JsonlDownloadRequestFrame {
  type: 'jsonl:download-request'
  agentId?: string
  /** Echoed on every frame of the answer, so the client can tell transfers apart. */
  transferId?: string
}

/** Incremental catch-up of a local transcript mirror. The server answers with a
 *  resumed stream (`jsonl:sync-begin` … `jsonl:sync-end`) or an order to start
 *  over (`jsonl:sync-reset`), never ambiguously: extending a mirror that is no
 *  longer a prefix would fabricate history. */
export interface JsonlSyncRequestFrame {
  type: 'jsonl:sync-request'
  /** File fingerprint the client's mirror was built from. */
  sinceHead?: string
  /** How many bytes of the transcript the client already holds. */
  sincePos?: number
  /** Start offset of the LAST record the client holds, with its uuid: same
   *  offset, same record, or no resume. */
  lastPos?: number
  lastUuid?: string
}

/** One archived compact segment, whole, by timestamp range, from the stored
 *  transcript. Empty `fromTs` = from the start; empty `toTs` = to the newest. */
export interface JsonlSegmentRequestFrame {
  type: 'jsonl:segment-request'
  fromTs: string
  toTs: string
  beforePos?: number
  paged?: boolean
}

/** The client host's reply to a server-initiated `hook:execute`. */
export interface HookResponseFrame {
  type: 'hook:response'
  requestId: string
  result: {
    stdout: string
    stderr: string
    exitCode: number
    outcome: 'success' | 'error' | 'timeout' | 'cancelled'
    jsonOutput?: Record<string, unknown>
    durationMs: number
  }
}

/** The engine new chats open with; the server answers with `agent:preferences`. */
export interface AgentSetDefaultEngineFrame {
  type: 'agent:set-default-engine'
  engine: AgentEngine
}

/** GPT models for the selector. `token` lets the selector ask before a session exists. */
export interface CodexModelsRequestFrame {
  type: 'codex:models'
  token?: string
}

/** An engine's models for the selector, from its driver. `preferences` also
 *  asks for a fresh `agent:preferences`. */
export interface EngineModelsRequestFrame {
  type: 'engine:models'
  engine: AgentEngine
  token?: string
  preferences?: boolean
}

export type TransferFrame =
  | RegisterExternalToolsFrame
  | RegisterExternalContentFrame
  | JsonlDownloadRequestFrame
  | JsonlSyncRequestFrame
  | JsonlSegmentRequestFrame
  | HookResponseFrame
  | AgentSetDefaultEngineFrame
  | CodexModelsRequestFrame
  | EngineModelsRequestFrame
  | { type: 'jsonl:subagent-select'; agentId: string | null }
