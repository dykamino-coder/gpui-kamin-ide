// Frames a client sends on the session socket (/ws/session), one declaration
// for both ends: the client library builds them, the server reads them. A
// field is declared as the server accepts it, so a sender that leaves an
// optional field out (an older client) still conforms.
import type { SubmissionActionRequest, SubmissionRequest } from '@kamin/bridge-submissions'
import type { CommandReport } from './command-report.js'
import type { ClientTiming } from './mcp-timing.js'
import type { ChatPermissionPolicy } from './permission-policy.js'
import type {
  HistoryRequest,
  HostDeclarationFrame,
  SessionCreateMessage,
  ToolDefinition,
} from './session-create-message.js'
import type { AgentEngine } from './engine-description.js'
import type { TransferFrame } from './client-frames-transfer.js'

import type { ConsoleFrame } from './console-frames.js'
export type { SessionDrawnFrame, SessionConsoleRequestFrame } from './console-frames.js'
export type { SessionCreateMessage }

/** What the client reports for each post hook it ran, so no engine runs it again (contracts hook-decision.ts re-exports it). */
export interface PostHookRun {
  hookId: string
  outcome: 'success' | 'error' | 'timeout' | 'cancelled'
  exitCode: number
  durationMs: number
  /** The hook ended normally, but its answer could not be read. */
  invalid?: true
}

export interface SessionInputFrame {
  type: 'session:input'
  data: string
}

/** User pressed Stop: abort the in-flight upstream stream AND SIGINT the CLI. */
export interface SessionInterruptFrame {
  type: 'session:interrupt'
  /** Names this press: a client that comes back is told the last one that arrived (`lastStop`). */
  stopId?: string
  /** Escape: also return every message Bridge still holds to its sender. */
  returnQueue?: boolean
}

export interface SessionResizeFrame {
  type: 'session:resize'
  cols: number
  rows: number
}

/** Client explicitly ends the session (Disconnect button / tab close). Unlike a
 *  bare socket drop, which only detaches the session for a grace window, this
 *  destroys it; `handoff` passes it to another client first. */
export interface SessionEndFrame {
  type: 'session:end'
  handoff?: boolean
  /** The app closes: a running turn is cut, and what waited goes back to the person (server 6.3.289). */
  leaving?: boolean
}

/** Resume a stored conversation. The released client builds it from the same
 *  fields as `session:create` plus the conversation. */
export interface SessionResumeFrame {
  type: 'session:resume'
  /** The session wire the client speaks (WIRE.session); absent: 1. */
  wire?: number
  workspacePermission?: ChatPermissionPolicy
  effort?: string
  hookSyncFailed?: boolean
  codexHookProtocol?: 1
  /** Missing transcript returns session:resume-not-found without spawning. */
  noSpawnOnNotFound?: boolean
  /** Join the running session only; when none runs, answer session:not-running. */
  attachOnly?: boolean
  /** Opened only to be read: show the history and start no engine before the first act.
   *  An older server ignores it and starts the chat. */
  startAsleep?: boolean
  /** With attachOnly or startAsleep: the owner of this chat's tool tasks. An unfinished one starts the session. */
  taskOwner?: string | undefined
  token: string
  conversationId: string
  cwd?: string
  cols?: number
  rows?: number
  /** External MCP tool schemas to register before the CLI starts. */
  externalTools?: ToolDefinition[]
  /** Client streaming-protocol version (see session:create). */
  protocolVersion?: number
  /** Newest submission format the client reads (see session:create). */
  submissionWire?: number
  history?: HistoryRequest
  /** A resume respawns the CLI, so it carries the standing instructions too. */
  basePrompt?: string
  thinkingDisplay?: 'summarized' | 'updates'
  transcriptMirrorDir?: string
  host?: HostDeclarationFrame
  /** Ignored on a live reattach; a cold resume trusts the transcript's engine. */
  engine?: AgentEngine
  /** The hook upload is still running: history now, the CLI after
   *  `session:config-ready`, announced by `session:started`. */
  configPending?: true
  configOnAttach?: true
}

/** Read a stored conversation without opening it: its newest page, or what follows the client's own copy.
 *  No session and no engine starts, and no other client loses the chat. Pages before it are asked on the
 *  same socket (`jsonl:segment-request`). An older server ignores the frame. */
export interface HistoryReadFrame {
  type: 'history:read'
  /** The session wire the client speaks (WIRE.session). */
  wire?: number
  token: string
  conversationId: string
  history?: HistoryRequest
}

/** The hook upload of a `configPending` resume finished. Older clients sent
 *  neither field; the server reads a missing one as "not failed". */
export interface SessionConfigReadyFrame {
  type: 'session:config-ready'
  attachId?: string
  hookSyncFailed?: boolean
  codexHookProtocol?: 1
}

/** Live `/effort`; a CLI restart only as fallback. */
export interface SessionChangeEffortFrame {
  type: 'session:change-effort'
  effort: string
}

/** Live `/model`; a CLI restart only as fallback. */
export interface SessionChangeModelFrame {
  type: 'session:change-model'
  model: string
  basePrompt?: string
}

/** A model of another engine picked in the chat: the conversation goes on
 *  there, in the same chat. Refused with `session:engine-switch-failed`. */
export interface SessionSwitchEngineFrame {
  type: 'session:switch-engine'
  engine: AgentEngine
  model?: string
  basePrompt?: string
  shownTurn?: unknown
  /** The client keeps the chat it shows (session:restarted.historyKept). */
  keepHistory?: true
  /** The same pick sent again after a lost connection: it moves the chat once. */
  requestId?: string
}

export interface McpResponseFrame {
  type: 'mcp:response'
  executorId?: string | undefined
  taskOwner?: string
  sessionId?: string
  requestId: string
  result: unknown
  /** Durations on this host, read by the server's per-call trace (validated on use). */
  timing?: ClientTiming
  /** The post hooks the client ran on `result` before sending it; no engine runs them again. */
  postHooks?: { ran: PostHookRun[] }
}

export interface McpDeniedFrame {
  type: 'mcp:denied'
  executorId?: string | undefined
  taskOwner?: string
  sessionId?: string
  requestId: string
  reason: string
}

/** Answer to an elicitation request (AskUserQuestion, ExitPlanMode, a permission). */
export interface ElicitationResponseFrame {
  type: 'elicitation:response'
  requestId: string
  action: 'accept' | 'deny' | 'dismiss'
  content?: Record<string, unknown>
}

export type CommandClientMessage =
  | { type: 'commands:list' }
  | { type: 'commands:clear' }
  | { type: 'commands:stop'; id: string }
  | { type: 'commands:output'; id: string }
  | { type: 'commands:report'; report: CommandReport }

export type ClientMessage =
  | CommandClientMessage
  | TransferFrame
  | SessionCreateMessage
  | SessionResumeFrame
  | HistoryReadFrame
  | SessionEndFrame
  | SessionInputFrame
  | SessionInterruptFrame
  | SessionResizeFrame
  | ConsoleFrame
  | SessionConfigReadyFrame
  | SessionChangeEffortFrame
  | SessionChangeModelFrame
  | SessionSwitchEngineFrame
  | SubmissionRequest
  | SubmissionActionRequest
  | McpResponseFrame
  | McpDeniedFrame
  | ElicitationResponseFrame
  | import('@kamin/bridge-elicitation').ClientElicitationRequest
  | import('@kamin/bridge-elicitation').ClientElicitationCancel
  /** Liveness probe; answered with session:pong at once (browsers hide protocol pings). */
  | { type: 'session:ping' }
  | { type: 'session:warm' }
  | {
      type: 'session:conversation-id-ack'
      sessionId: string
      conversationId: string
      revision: number
    }
  | {
      type: 'session:change-claude-permission-mode'
      sessionId: string
      mode: string
    }
  | {
      type: 'session:codex-collaboration'
      sessionId: string
      mode: 'default' | 'plan'
    }
  | {
      type: 'session:workspace-permission'
      sessionId: string
      mode: ChatPermissionPolicy
    }
  | { type: 'session:update-base-prompt'; basePrompt: string }
  | { type: 'session:delete-data'; conversationId: string }
  | { type: 'mcp:permission-check'; requestId: string }
  | {
      type: 'mcp:todo-check'
      requestId: string
      ids: string[]
      createdIds?: string[]
    }
  | { type: 'mcp:progress'; requestId: string; step: number }
  | { type: 'mcp:executor-ready'; executorId: string }
  | {
      type: 'mcp:receipt'
      sessionId: string
      requestId: string
      taskOwner: string
      executorId: string
      state: 'running' | 'indeterminate' | 'lost' | 'acknowledged'
    }
