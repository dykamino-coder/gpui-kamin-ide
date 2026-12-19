// The `session:create` frame: what a client sends to start a session and the
// server accepts. One schema for both ends; the server's WsMsgSessionCreate and
// the client protocol's union member are this type. A caller does not fill it
// by hand: the SDK builds it (sessionStartFrame) from the caller's options.
import type { HistoryCursor } from './history.js'
import type { ChatPermissionPolicy } from './permission-policy.js'
import type { AgentEngine } from './engine-description.js'

export type { HistoryCursor }

/** A cold panel needs the latest page even for a matching mirror. Keeping
 * the proof separate preserves this behaviour with older servers that only
 * know the incremental cursor. */
export type HistoryRequest = { mode?: 'paged' } & (
  { cursor?: HistoryCursor; pageProof?: never } | { cursor?: never; pageProof: HistoryCursor }
)

/** An external MCP tool the client registers for the session. */
export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Routing metadata from the client MCP manager; not part of tools/list JSON. */
  serverName?: string
}

/** A host's declaration as sent. The server reads one without a 	ools array as no declaration and drops unknown tools. */
export interface HostDeclarationFrame {
  tools?: readonly string[]
  platform?: string
  place?: string
  home?: string
  taskCreationProtocol?: 1
  /** The hook operations this client executes (contracts hook-operations.ts, PP-4). */
  hookOperations?: readonly string[]
  taskCompletionProtocol?: 1
}

export interface SessionCreateMessage {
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
  /** Newest submission format the client reads (`SUBMISSION_WIRE`); absent → 1. */
  submissionWire?: number
  /** The session wire the client speaks (WIRE.session); absent: 1. */
  wire?: number
  history?: HistoryRequest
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
  host?: HostDeclarationFrame
  /** Agent engine for a NEW chat (absent → Claude). Ignored on a live reattach;
   *  a cold resume trusts the transcript's own engine over this hint. */
  engine?: AgentEngine
  /** The session this tab had before its socket dropped (a tab without a
   *  conversation to resume). The server reuses it when it can serve this
   *  create, otherwise ends it first: one session per tab. Older servers
   *  ignore the field; older clients send none. */
  previousSessionId?: string
}
