import type { ToolDefinition } from './pty'
import type { HistoryRequest } from './history'
import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'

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
  /** Newest submission format the client reads (`SUBMISSION_WIRE`); absent → 1. */
  submissionWire?: number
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
  host?: { tools: string[]; platform?: string; place?: string; home?: string }
  /** Agent engine for a NEW chat (absent → Claude). Ignored on a live reattach;
   *  a cold resume trusts the transcript's own engine over this hint. */
  engine?: 'claude' | 'codex'
  /** The session this tab had before its socket dropped (a tab without a
   *  conversation to resume). The server reuses it when it can serve this
   *  create, otherwise ends it first: one session per tab. Older servers
   *  ignore the field; older clients send none. */
  previousSessionId?: string
}
