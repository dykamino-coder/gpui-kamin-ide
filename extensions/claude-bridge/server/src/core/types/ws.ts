// ============================================================================
// WebSocket protocol messages (multiplexed on /ws/session)
// ============================================================================

import type { ToolDefinition } from './pty'
import type { ChatPermissionPolicy } from '../../shared/permission-policy'

// -- Client host → Server --

export interface WsMsgSessionCreate {
  type: 'session:create'
  workspacePermission?: ChatPermissionPolicy
  effort?: string
  /** The chat's model, started with as a launch argument (`--model`), which
   *  never touches the CLI's saved default — unlike a live `/model`. Dropped
   *  when the chat opens on another engine than the one asked for. */
  model?: string
  hookSyncFailed?: boolean
  codexHookProtocol?: 1
  token: string
  /** Optional working directory for Claude CLI */
  cwd?: string
  /** Initial terminal size */
  cols?: number
  rows?: number
  /** External MCP tool schemas to register before PTY starts */
  externalTools?: ToolDefinition[]
  /** Client streaming-protocol version. >=1 → server sends incremental
   *  `streaming:delta` frames between boundary snapshots instead of a full
   *  snapshot every tick. Absent/0 → legacy full-snapshot streaming. */
  protocolVersion?: number
  history?: { mode?: 'paged'; cursor?: { head: string; pos: number; lastPos?: number; lastUuid?: string } }
  /** The user's standing instructions for this token. APPENDED to the technical
   *  system prompt (buildSystemPrompt) — never replaces it. Rides the session
   *  message so nothing has to be stored or synced server-side. */
  basePrompt?: string
  /** Thinking display for this chat's CLI (INC-2026-0098): `summarized`
   *  (the default) returns readable thinking, `updates` keeps the CLI's own. */
  thinkingDisplay?: 'summarized' | 'updates'
  /** Absolute dir where THIS client mirrors the full transcript (one
   *  `<conversationId>.jsonl` per conversation). Embedded in the CLI system
   *  prompt so Claude can read its own history via the user-tools file MCP,
   *  which runs on the same (client) machine. */
  transcriptMirrorDir?: string
  /** What this client host can execute: built-in tool names, platform and the
   *  name of the place where they run. The server serves exactly the declared
   *  tools and words its instructions from it; absent (older clients) → full
   *  tool list and the legacy texts. */
  host?: { tools: string[]; platform?: string; place?: string; home?: string }
  /** Agent engine for a NEW chat (absent → Claude). Ignored on a live reattach;
   *  a cold resume trusts the transcript's own engine over this hint. */
  engine?: 'claude' | 'codex'
}

export interface WsMsgSessionInput {
  type: 'session:input'
  data: string
}

/** User pressed Stop: abort the in-flight upstream stream AND SIGINT the CLI. */
export interface WsMsgSessionInterrupt {
  type: 'session:interrupt'
  /** Escape: also return every message Bridge still holds to its sender. */
  returnQueue?: boolean
}

/**
 * Submit a full user message: wraps in bracketed paste, waits for the CLI
 * to echo it back in its input buffer, then sends exactly one CR. Replaces
 * the fragile "paste + timed retries of \r" dance on the renderer side.
 */
export interface WsMsgSessionSubmitText {
  type: 'session:submitText'
  data: string
  submissionId?: string
  submissionContext?: import('./submission').SubmissionContext
}

export interface WsMsgSessionResize {
  type: 'session:resize'
  cols: number
  rows: number
}

/** The client's console has drawn the session's output up to `total`, the
 *  running count the server stamps on each `session:output` of this connection. */
export interface WsMsgSessionDrawn {
  type: 'session:drawn'
  total: number
}

export interface WsMsgMcpResponse {
  type: 'mcp:response'
  taskOwner?: string
  executorId?: string
  sessionId?: string
  requestId: string
  result: unknown
  /** Client host durations (mcp-trace `ClientTiming`); validated on use. */
  timing?: unknown
}

export interface WsMsgMcpDenied {
  type: 'mcp:denied'
  taskOwner?: string
  executorId?: string
  sessionId?: string
  requestId: string
  reason: string
}

/** Client responds to an elicitation request (AskUserQuestion, ExitPlanMode, etc.) */
export interface WsMsgElicitationResponse {
  type: 'elicitation:response'
  requestId: string
  action: 'accept' | 'deny' | 'dismiss'
  content?: Record<string, unknown>
}

/** Client explicitly ends the session (Disconnect button / tab close).
 *  Unlike a bare WS drop — which only DETACHES the session for a grace
 *  window awaiting reattach — this destroys it immediately. */
export interface WsMsgSessionEnd {
  type: 'session:end'
  handoff?: boolean
}

/** Client requests session resume */
export interface WsMsgSessionResume {
  type: 'session:resume'
  workspacePermission?: ChatPermissionPolicy
  effort?: string
  hookSyncFailed?: boolean
  codexHookProtocol?: 1
  /** Missing transcript returns session:resume-not-found without spawning. */
  noSpawnOnNotFound?: boolean
  token: string
  conversationId: string
  cwd?: string
  cols?: number
  rows?: number
  /** External MCP tool schemas to register before PTY starts */
  externalTools?: ToolDefinition[]
  /** Client streaming-protocol version — see WsMsgSessionCreate. */
  protocolVersion?: number
  history?: { mode?: 'paged'; cursor?: { head: string; pos: number; lastPos?: number; lastUuid?: string } }
  /** See WsMsgSessionCreate. A resume respawns the CLI, so it must carry the
   *  prompt too — otherwise the instructions would only ever reach brand-new
   *  sessions and silently vanish on every reconnect. */
  basePrompt?: string
  /** See WsMsgSessionCreate. */
  thinkingDisplay?: 'summarized' | 'updates'
  /** See WsMsgSessionCreate. */
  transcriptMirrorDir?: string
  /** See WsMsgSessionCreate. */
  host?: { tools: string[]; platform?: string; place?: string; home?: string }
  /** Agent engine for a NEW chat (absent → Claude). Ignored on a live reattach;
   *  a cold resume trusts the transcript's own engine over this hint. */
  engine?: 'claude' | 'codex'
  /** The client has not finished its hook upload: the server answers with
   *  history at once (`session:created` with `cliPending`), and starts the CLI
   *  after `session:config-ready`, then says `session:started`. Absent → the
   *  resume runs as before (older clients, the browser client). */
  configPending?: true
}

/** The client's hook upload for a `configPending` resume finished. */
export interface WsMsgSessionConfigReady {
  type: 'session:config-ready'
  hookSyncFailed?: boolean
  codexHookProtocol?: 1
}

/** Client requests effort level change (live `/effort`; PTY restart only as fallback) */
export interface WsMsgSessionChangeEffort {
  type: 'session:change-effort'
  effort: string
}

/** Client requests model change (live `/model`; PTY restart only as fallback) */
export interface WsMsgSessionChangeModel {
  type: 'session:change-model'
  model: string
  basePrompt?: string
}

/** A model of the other engine picked in the chat: the conversation goes on
 *  there, in the same chat. Refused with `session:engine-switch-failed`. */
export interface WsMsgSessionSwitchEngine {
  shownTurn?: unknown
  type: 'session:switch-engine'
  engine: 'claude' | 'codex'
  model?: string
  basePrompt?: string
}

/** Client saved new standing instructions (Base Prompt) mid-conversation. */
export interface WsMsgSessionUpdateBasePrompt {
  type: 'session:update-base-prompt'
  basePrompt: string
}

/** Client requests deletion of session data (settingsDir + JSONL) */
export interface WsMsgSessionDeleteData {
  type: 'session:delete-data'
  conversationId: string
}

/** Client registers external MCP tools with the server session */
export interface WsMsgRegisterExternalTools {
  type: 'mcp:register-external-tools'
  tools: ToolDefinition[]
}

export interface WsMsgRegisterExternalContent {
  type: 'mcp:register-external-content'
  resources: import('./pty').ExternalResourceDefinition[]
  resourceTemplates: import('./pty').ExternalResourceTemplateDefinition[]
  prompts: import('./pty').ExternalPromptDefinition[]
}

/** Client requests raw JSONL file download */
export interface WsMsgJsonlDownloadRequest {
  type: 'jsonl:download-request'
  agentId?: string
  /** Echoed on every frame of the answer, so the client can tell transfers apart. */
  transferId?: string
}

/** Incremental catch-up: the client mirrors the transcript locally and asks for
 *  everything it does not already hold. The server answers with either a
 *  resumed stream or an order to start over — never ambiguously, because
 *  extending a mirror that is no longer a prefix would fabricate history. */
export interface WsMsgJsonlSyncRequest {
  type: 'jsonl:sync-request'
  /** File fingerprint the client's mirror was built from. */
  sinceHead?: string
  /** How many bytes of the transcript the client already holds. */
  sincePos?: number
  /** Start offset of the LAST record the client holds, with its uuid. The server
   *  reads that record and compares: same offset, same record, or no resume.
   *  Without this a repair that shifts offsets by exactly one record length
   *  lands on another record's boundary and passes unnoticed. */
  lastPos?: number
  lastUuid?: string
}

/** Client asks the server to load ONE archived compact segment whole, by
 *  TIMESTAMP range — the "view an old conversation" path. Served from the
 *  authoritative transcript file (the client's local mirror is a bounded tail
 *  and may not hold this range). Empty `fromTs` = from the start; empty `toTs` =
 *  to the newest. */
export interface WsMsgJsonlSegmentRequest {
  type: 'jsonl:segment-request'
  fromTs: string
  toTs: string
  beforePos?: number
  paged?: boolean
}

/** VSIX bridge host's reply to a server-initiated `hook:execute` — local-host shell
 *  finished running the hook command, returns stdout/stderr/exit. */
export interface WsMsgHookResponse {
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

export type CommandClientMessage =
  | { type: 'commands:list' }
  | { type: 'commands:clear' }
  | { type: 'commands:stop'; id: string }
  | { type: 'commands:output'; id: string }
  | { type: 'commands:report'; report: import('../../shared/commands').CommandReport }

export type ClientToServerMsg =
  | CommandClientMessage
  | WsMsgSessionCreate
  | WsMsgSessionEnd
  | WsMsgSessionInput
  | WsMsgSessionInterrupt
  | {
      type: 'session:submission-action'
      id: string
      action: 'cancel' | 'push' | 'interrupt' | 'steer' | 'close-dialog' | 'dismiss'
      dialogEpoch?: string
    }

  /** The user started typing in a chat reported `hibernation: 'asleep'`:
   *  start its CLI now (behind wakes that already carry a message). */
  | { type: 'session:warm' }
  | { type: 'session:conversation-id-ack'; sessionId: string; conversationId: string; revision: number }
  | WsMsgSessionSubmitText
  | WsMsgSessionResize
  | WsMsgSessionDrawn
  | WsMsgMcpResponse
  | WsMsgMcpDenied
  | { type: 'mcp:executor-ready'; executorId: string }
  | {
      type: 'mcp:receipt'
      taskOwner: string
      executorId: string
      requestId: string
      sessionId: string
      state: 'running' | 'indeterminate' | 'acknowledged'
    }
  | WsMsgElicitationResponse
  | WsMsgSessionResume
  | WsMsgSessionConfigReady
  | { type: 'session:change-claude-permission-mode'; sessionId: string; mode: string }
  | { type: 'session:codex-collaboration'; sessionId: string; mode: 'default' | 'plan' }
  | { type: 'session:workspace-permission'; sessionId: string; mode: ChatPermissionPolicy }
  | WsMsgSessionChangeEffort
  | WsMsgSessionChangeModel
  | WsMsgSessionSwitchEngine
  | WsMsgSessionUpdateBasePrompt
  | WsMsgSessionDeleteData
  | WsMsgRegisterExternalTools
  | WsMsgRegisterExternalContent
  | WsMsgJsonlDownloadRequest
  | WsMsgJsonlSyncRequest
  | WsMsgJsonlSegmentRequest
  | { type: 'jsonl:subagent-select'; agentId: string | null }
  | WsMsgHookResponse
  | WsMsgAgentSetDefaultEngine
  | WsMsgCodexModelsRequest
  | WsMsgEngineModelsRequest

/** Per-user "main agent": the engine new chats open with. Needs an authenticated socket.
 *  The server answers, and also pushes after every session:created, with
 *  `{ type: 'agent:preferences', defaultEngine, auth, engines }` (`engines`:
 *  the registered engines with what the chat client builds its menus from,
 *  session-ws-agent.ts agentEngineInfos); clients send that engine
 *  explicitly in session:create. `auth` says which engines the server is signed
 *  in to (`{ claude: { loggedIn, reason }, codex: {...} }`, loggedIn null =
 *  unknown); it is pushed again on every sign-in or sign-out. A signed-out
 *  engine is refused as the main agent (`error` + the unchanged default). */
export interface WsMsgAgentSetDefaultEngine {
  type: 'agent:set-default-engine'
  engine: 'claude' | 'codex'
}

/** GPT models for the selector, from the shared codex app-server (model/list). */
export interface WsMsgCodexModelsRequest {
  type: 'codex:models'
  /** Bridge token; lets the selector ask before any session exists. */
  token?: string
}

/** An engine's models for the selector, from its driver (EngineDriver.listModels). */
export interface WsMsgEngineModelsRequest {
  type: 'engine:models'
  engine: string
  /** Bridge token; lets the selector ask before any session exists. */
  token?: string
  /** Also answer with a fresh agent:preferences (one request of a selector
   *  opening carries it). */
  preferences?: boolean
}

// -- Server → client host --
