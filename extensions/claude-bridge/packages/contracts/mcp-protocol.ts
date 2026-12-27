import type { CommandSnapshot } from './commands'
import type { PostHookCall } from './hook-decision'
import type { ConversationCostTotals } from './conversation-cost'
import type { JsonlStatus } from './jsonl-types'
import type { WireRefusal } from './wire-versions'
import type {
  AgentEngine,
  AgentPreferencesPayload,
  CodexAccountInfo,
  CodexModelsPayload,
  EngineModelsPayload,
  SessionUsage,
  TabInfo,
} from './types'
// Client → server frames: client-frames.ts.
export type { ClientMessage } from './client-frames'

/** Live only. A reconnect stays current until progress or an explicit clear. */
export type StreamingStatus =
  | { code: number; retryAfterMs?: number | undefined }
  | { reconnect: { attempt?: number; limit?: number; warning?: { text: string; details: string } } | null }

// Server → VSIX bridge host
export type ServerMessage =
  | {
      type: 'session:claude-permissions'
      sessionId: string
      available: readonly string[]
      selected?: string
      requested?: string
      reason?: string
    }
  | {
      type: 'session:delete-result'
      conversationId: string
      ok: boolean
      error?: string
      /** Stable failure code, without paths (deletion-error.ts). */
      code?: string
    }
  | { type: 'commands:request' }
  | {
      type: 'commands:snapshot'
      snapshot: CommandSnapshot
    }
  | { type: 'commands:output'; id: string; output: string }
  | { type: 'commands:stop-shell'; id: string; owner: string }
  | { type: 'mcp:todo-result'; requestId: string; allowed: boolean; reason?: string }
  | { type: 'mcp:permission-result'; requestId: string; ask: boolean; reason?: string }
  | { type: 'mcp:cancel'; requestId: string; taskOwner?: string }
  | {
      type: 'mcp:task-status'
      requestId: string
      taskOwner: string
      executorId: string
      cancelRequested?: boolean
    }
  | {
      type: 'mcp:receipt-ack'
      sessionId: string
      requestId: string
      taskOwner: string
      executorId: string
    }
  | {
      type: 'mcp:result-ack'
      taskOwner?: string
      executorId?: string
      sessionId?: string
      requestId: string
      accepted: boolean
    }
  | { type: 'session:resume-not-found' } | { type: 'session:not-running' }
  | { type: 'session:config-request'; attachId: string }
  | {
      type: 'session:codex-collaboration'
      sessionId: string
      codexCollaboration: NonNullable<TabInfo['codexCollaboration']>
    }
  | {
      type: 'session:created'
      /** The session wire both sides speak (the client's WIRE.session or lower); absent: 1. */
      wire?: number
      sessionEndProtocol?: 1; consoleReplay?: 1 // the server answers session:console-request
      /** Newest submission format the server reads. */
      submissionWire?: number
      /** Elicitation relay version the server speaks (CLIENT_ELICITATION_FEATURE). */
      clientElicitation?: number
      /** Largest input the server takes in one frame. */
      inputBytes?: number
      codexCollaboration?: TabInfo['codexCollaboration']
      mcpTaskOwner?: string
      resumeNotFound?: boolean
      sessionId: string
      effort?: string | null
      model?: string | null
      settingsDir?: string
      engine?: AgentEngine
      /** The requested engine is signed out; this chat runs the other one. */
      engineNotice?: string
      reattached?: boolean
      /** History now; CLI starts after `session:config-ready`, announced by `session:started`. */
      cliPending?: boolean
    }
  /** The CLI of a `cliPending` session runs (same session, same transcript). */
  | {
      type: 'session:started'
      wire?: number
      sessionEndProtocol?: 1; consoleReplay?: 1
      submissionWire?: number
      clientElicitation?: number
      inputBytes?: number
      codexCollaboration?: TabInfo['codexCollaboration']
      mcpTaskOwner?: string
      resumeNotFound?: boolean
      sessionId: string
      effort?: string | null
      model?: string | null
      settingsDir?: string
      engine?: AgentEngine
    }
  | ({ type: 'agent:preferences' } & AgentPreferencesPayload)
  | ({ type: 'codex:models' } & CodexModelsPayload)
  | ({ type: 'engine:models' } & EngineModelsPayload)
  | ({
      type: 'codex:auth'
      sessionId?: string
    } & CodexAccountInfo)
  | { type: 'session:output'; sessionId?: string; data: string; total?: number; screen?: 'reconnect' | 'asked' }
  | { type: 'session:closing'; sessionId: string }
  | { type: 'session:closed'; sessionId: string; outcome: 'success' | 'error' | 'unacknowledged' }
  | { type: 'session:exit'; code: number; sessionId: string }
  | {
      type: 'session:error'
      sessionId?: string
      error: string
      fatal?: boolean
      configurationRejected?: boolean
      /** The client's session wire is one this server cannot read (with retry: false). */
      wireRefused?: WireRefusal
      /** The server relays SessionEnd here first; session:closed ends it (sessionEndProtocol 1). */
      awaitClosed?: boolean
      /** `false`: the same start would be refused again (signed-out or disabled engine): no auto retry. */
      retry?: false
    }
  | {
      type: 'mcp:call'
      confirmed?: boolean; permissionHook?: boolean; taskCompletionHook?: boolean; taskCreationHook?: boolean; rerunLost?: boolean
      postHooks?: PostHookCall[] // run on the result before it is sent (client post-tool-hooks.ts)
      progress?: boolean
      serverSkillCatalog?: boolean
      preparation?: boolean // Bounded Read during cold resume, before session binding.
      executorId?: string
      cancelRequested?: boolean
      taskDeadlineMs?: number
      taskOwner?: string
      requestId: string
      toolName: string
      input: Record<string, unknown>
    }
  | {
      type: 'jsonl:display'
      sessionId: string
      messageId: string
      displayContent: string
    }
  | {
      type: 'jsonl:entries'
      entries: unknown[]
      /** Part of a history replay, not live. */
      replay?: boolean
      sessionId?: string
      conversationId?: string
      revision?: number
    }
  | {
      type: 'jsonl:status'
      sessionId?: string
      conversationId?: string
      revision?: number
      status: JsonlStatus['status']
      filePath?: string
      error?: string
      compacted?: boolean
      replayComplete?: boolean
      fileHead?: string
      fileSize?: number
      replayProgress?: { sent: number; total: number }
      segmentIndex?: { boundaries: { ts: string; turnStart?: string }[]; counts: number[]; left?: [number, number][] }
    }
  | {
      type: 'jsonl:segment-response'
      fromTs: string
      toTs: string
      records: unknown[]
      beforePos?: number
      nextPos?: number
      unavailable?: boolean
    }
  | {
      type: 'elicitation:request'
      requestId: string
      toolName: string
      message: string
      requestedSchema?: Record<string, unknown>
      /** A tool waits for the person's permission (Allow / Always / Deny). */
      permission?: { input: Record<string, unknown>; always: boolean; reason?: string }
      /** A connector asks, not the model; `message` names it for a client that does not read this. */
      connector?: { name?: string; message: string }
      /** When the server asked (ms): the wait is not the turn's work. */
      askedAt?: number
    }
  | {
      /** The server no longer asks this request: the client withdraws its card. */
      type: 'elicitation:resolved'
      requestId: string
    }
  | {
      /** After a reattach replay: the questions and tool calls still held; the client closes any other card. */
      type: 'session:open-requests'
      elicitations: string[]
      mcpCalls: string[]
    }
  | {
      type: 'session:agent-spawned'
      parentSessionId: string
      childSessionId: string
      agentName: string
      description: string
    }
  | {
      type: 'session:restarted'
      /** Committed public identity, if known at switch time. Also announced separately for older clients. */
      conversationId?: string
      revision?: number
      continues?: string
      engineNotice?: string
      codexCollaboration?: TabInfo['codexCollaboration']
      mcpTaskOwner?: string
      sessionId: string
      effort?: string | null
      model?: string | null
      /** Set when the chat moved to another engine (session:switch-engine). */
      engine?: AgentEngine
      engineSwitch?: import('./engine-switch-timing').EngineSwitchTiming
      /** The joining engine goes on from the records the client shows: keep them (no reload). */
      historyKept?: true
    }
  /** The engine switch was refused; the chat keeps running as it was. */
  | { type: 'session:engine-switch-failed'; error: string }
  /** Where a running switch is: the client shows it beside the pick (engine-switch-timing). */
  | { type: 'session:engine-switch-progress'; step: import('./engine-switch-timing').EngineSwitchStep }
  // The model changed in the running PTY (/model): the same sessionId, no replay.
  | {
      type: 'session:model-changed'
      sessionId: string
      effort?: string | null
      model?: string | null
      /** The PTY was not restarted. Without the field (an older server) it was. */
      inPlace?: boolean
    }
  | {
      type: 'jsonl:subagent-entries'
      sessionId?: string
      conversationId?: string
      revision?: number
      agentName: string
      entries: unknown[]
      agentId?: string
    }
  /** Answers to jsonl:sync-request: start over, or the missing tail between begin and end. */
  | { type: 'jsonl:sync-reset'; reason?: 'no-transcript'; head?: string; size?: number }
  | { type: 'jsonl:sync-begin'; from?: number; head?: string; size?: number }
  | { type: 'jsonl:sync-end'; head?: string; size?: number }
  | { type: 'session:pong' } // the answer to session:ping, at once
  | { type: 'session:title'; sessionId?: string; title: string } // '': the session moved to a chat without a title yet
  | { type: 'session:usage'; sessionId: string; usage: SessionUsage }
  | { type: 'session:cost'; sessionId: string; cost: ConversationCostTotals }
  | {
      type: 'session:conversation-id'
      sessionId: string
      conversationId: string
      revision?: number
      continues?: string // continues: the identity of this chat it takes over (its history entry)
    }
  | import('@kamin/bridge-client/protocol').SessionActivityFrame
  | {
      type: 'jsonl:download-response'
      /** Echoed from the request, so the client tells transfers apart. */
      transferId?: string
      content: string | null
      fileName: string | null
      error?: string
    }
  | import('@kamin/bridge-submissions').SubmissionReceipt
  | import('@kamin/bridge-elicitation').ClientElicitationAnswer
  | { type: 'session:handoff'; sessionId: string; transferable: string[] }
  | { type: 'jsonl:download-begin'; transferId?: string; fileName: string | null; total: number }
  | { type: 'jsonl:download-chunk'; transferId?: string; chunk: string; sent: number; total: number }
  | { type: 'jsonl:download-end'; transferId?: string; fileName: string | null; total: number; sent?: number }
  | {
      type: 'hook:execute'
      /** A Codex tool hook: the client runs it as Codex would (source, matcher, handler). */
      codexToolHook?: { source: string; matcher?: string; handler: unknown }
      requestId: string
      sessionId: string
      hookId: string
      /** The engine the plugin declares this hook for, when it is for that one only. */
      engine?: string
      event: string
      command: string
      args?: string[]
      pluginId?: string
      /** Unset: the client picks (Git Bash, else PowerShell on Windows). */
      shell?: string
      cwd?: string
      env?: Record<string, string>
      payload: Record<string, unknown>
      timeoutMs?: number
    }
  | {
      type: 'streaming:entry'
      sessionId: string
      /** A transcript entry with its live-only fields. */
      entry: object
    }
  | {
      type: 'streaming:delta'
      sessionId: string
      msgId: string
      blockIdx: number
      appendText: string
      kind: 'text' | 'thinking'
    }
  | ({ type: 'streaming:status'; sessionId: string } & StreamingStatus)
