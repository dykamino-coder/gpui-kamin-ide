// ============================================================================
// WebSocket protocol messages (multiplexed on /ws/session)
// ============================================================================

import type { JsonlEntry } from '../../shared/jsonl-types'
import type { ToolDefinition, TreeNode } from './pty'

// -- Client host → Server --

export interface WsMsgSessionCreate {
  type: 'session:create'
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

export interface WsMsgSessionCreated {
  type: 'session:created'
  mcpTaskOwner?: string
  sessionId: string
  /** Resume target conversation was not found — a fresh session started instead. */
  resumeNotFound?: boolean
  /** Engine running this chat; absent from older servers = Claude. */
  engine?: 'claude' | 'codex'
  /** The requested engine is signed out: why this chat runs the other one. */
  engineNotice?: string
  /** The most UTF-8 bytes of input this session holds before the CLI takes
   *  it (its input budget): no single message can be larger. */
  inputBytes?: number
}

export interface WsMsgSessionOutput {
  type: 'session:output'
  data: string
  /** Console output only: the running count of characters sent on this
   *  connection, up to the end of this frame. The client reports what it drew
   *  against it (session:drawn); other notices written into the console have none. */
  total?: number
}

export interface WsMsgSessionExit {
  type: 'session:exit'
  code: number
  sessionId: string
}

export interface WsMsgSessionError {
  type: 'session:error'
  error: string
  fatal: true
  /** `false`: the same request would be refused again (a signed-out engine,
   *  a disabled engine, a question nobody can answer); the client shows the
   *  reason and does not start another session until the user retries. */
  retry?: false
}

export interface WsMsgMcpCall {
  type: 'mcp:call'
  taskDeadlineMs?: number
  executorId?: string
  cancelRequested?: boolean
  taskOwner?: string
  requestId: string
  toolName: string
  input: Record<string, unknown>
}

// JSONL streaming messages (Server → Client host)
export interface WsMsgJsonlEntries {
  type: 'jsonl:entries'
  entries: JsonlEntry[]
}

export interface WsMsgJsonlStatus {
  type: 'jsonl:status'
  status: 'searching' | 'watching' | 'error'
  filePath?: string
  error?: string
  compacted?: boolean
  replayComplete?: boolean
  fileHead?: string
  fileSize?: number
  replayProgress?: { sent: number; total: number }
  /** Authoritative compact-segment index, sent with replayComplete. */
  segmentIndex?: { boundaries: { ts: string }[]; counts: number[] }
}

/** Server's reply to `jsonl:segment-request` — one archived segment's records,
 *  read from the authoritative transcript by timestamp range. */
export interface WsMsgJsonlSegmentResponse {
  type: 'jsonl:segment-response'
  fromTs: string
  toTs: string
  records: JsonlEntry[]
  /** Set when the segment exceeded the one-frame byte budget; `records` then
   *  holds its oldest part only. */
  truncated?: boolean
}

/** Server sends elicitation request to the client (show widget) */
export interface WsMsgElicitationRequest {
  type: 'elicitation:request'
  requestId: string
  toolName: string
  message: string
  requestedSchema?: Record<string, unknown>
  /** A tool waits for the person's permission (Allow / Always / Deny). */
  permission?: { input: Record<string, unknown>; always: boolean }
}

/** The request ended without the client's answer (answered elsewhere, or no
 *  longer asked): the client withdraws its card. */
export interface WsMsgElicitationResolved {
  type: 'elicitation:resolved'
  requestId: string
}

/** Server notifies the client about agent spawn */
export interface WsMsgAgentSpawned {
  type: 'session:agent-spawned'
  parentSessionId: string
  childSessionId: string
  agentName: string
  description: string
}

/** Server sends full session tree update */
export interface WsMsgTreeUpdate {
  type: 'session:tree-update'
  tree: TreeNode[]
}

/** Server notifies the client that session was restarted (e.g., effort or model change) */
export interface WsMsgSessionRestarted {
  type: 'session:restarted'
  engineNotice?: string
  mcpTaskOwner?: string
  sessionId: string
  effort?: string
  model?: string
}

/** Server sends CLI activity status — either from OSC escape sequences
 *  (spinner/idle, the flappy fallback) OR from a deterministic source:
 *  bridge lifecycle hooks (UserPromptSubmit/Stop/Notification/…) and the
 *  Ctrl+C interrupt push. The `hookDriven` flag tells the client this beats
 *  the OSC heuristic; the extra flags carry the richer hook state. */
export interface WsMsgSessionActivity {
  type: 'session:activity'
  sessionId: string
  /** Raw OSC text including spinner icon, e.g. "⠒ Thinking..." or "✳ Claude Code" */
  rawTitle: string
  /** Whether CLI is actively working (spinner detected) vs idle (✳ or prompt) */
  isWorking: boolean
  /** Deterministic (hook/interrupt) source — overrides the OSC fallback client-side. */
  hookDriven?: boolean
  /** CLI is idle at the prompt, ready for input (Stop/SessionStart hooks). */
  promptReady?: boolean
  /** CLI is blocked waiting for the user (Notification hook: permission/answer). */
  waiting?: boolean
  /** Stop hook: the last assistant message text. */
  lastMessage?: string
  /** Notification hook: the message the CLI is waiting on. */
  notificationMessage?: string
  /** Idle hibernation: `asleep` — the CLI is stopped and the next message
   *  resumes it; `waking` — it is starting; `awake` — the new CLI is up. */
  hibernation?: 'asleep' | 'waking' | 'awake'
}

/** Server sends raw JSONL file content for download */
export interface WsMsgJsonlDownloadResponse {
  type: 'jsonl:download-response'
  content: string | null
  fileName: string | null
  error?: string
  /** The transfer this answers; download-begin/-chunk/-end carry it too. */
  transferId?: string
}

export type ServerToClientMsg =
  | {
      type: 'session:claude-permissions'
      sessionId: string
      available: readonly string[]
      selected?: string
      requested?: string
      reason?: string
    }
  /** The outcome of session:delete-data; a failed deletion kept the data. */
  | { type: 'session:delete-result'; conversationId: string; ok: boolean; error?: string; code?: string }
  | { type: 'commands:request' }
  | { type: 'commands:snapshot'; snapshot: import('../../shared/commands').CommandSnapshot }
  | { type: 'commands:output'; id: string; output: string }
  | { type: 'commands:stop-shell'; id: string; owner: string }
  | { type: 'session:resume-not-found' }
  | WsMsgSessionCreated
  | WsMsgSessionOutput
  | WsMsgSessionExit
  | WsMsgSessionError
  | { type: 'mcp:cancel'; requestId: string; taskOwner?: string }
  | WsMsgMcpCall
  | WsMsgJsonlEntries
  | WsMsgJsonlStatus
  | WsMsgElicitationRequest
  | WsMsgElicitationResolved
  | WsMsgAgentSpawned
  | WsMsgTreeUpdate
  | WsMsgSessionRestarted
  | WsMsgSessionActivity
  | WsMsgJsonlDownloadResponse
  | WsMsgJsonlSegmentResponse

/** @deprecated Use ClientToServerMsg. */
export type ElectronToServerMsg = ClientToServerMsg
/** @deprecated Use ServerToClientMsg. */
export type ServerToElectronMsg = ServerToClientMsg
