import type { CommandReport, CommandSnapshot } from './commands'
import type { SessionCreateMessage } from './session-create-message'
import type { ChatPermissionPolicy } from '../../../server/src/shared/permission-policy'
import type { AgentEngine, AgentPreferencesPayload, CodexAccountInfo, CodexModelsPayload, EngineModelsPayload, SubmissionContext, SubmissionUpdate, TabInfo } from './types'
// VSIX bridge host → Server
export type ClientMessage =
  | { type: 'mcp:permission-check'; requestId: string }
  | { type: 'mcp:todo-check'; requestId: string; ids: string[]; createdIds?: string[] }
  | { type: 'mcp:progress'; requestId: string; step: number }
  | { type: 'mcp:executor-ready'; executorId: string }
  | {
      type: 'mcp:receipt'
      sessionId: string
      requestId: string
      taskOwner: string
      executorId: string
      state: 'running' | 'indeterminate' | 'acknowledged'
    }
  | { type: 'commands:list' }
  | { type: 'commands:clear' }
  | { type: 'commands:stop'; id: string }
  | { type: 'commands:output'; id: string }
  | { type: 'commands:report'; report: CommandReport }
  | { type: 'jsonl:subagent-select'; agentId: string | null }
  | SessionCreateMessage
  | { type: 'agent:set-default-engine'; engine: AgentEngine }
  | { type: 'codex:models' }
  | {
      type: 'engine:models'
      engine: AgentEngine
      preferences?: true
    }
  | { type: 'session:input'; data: string }
  | { type: 'session:interrupt'; returnQueue?: boolean }
  | { type: 'session:warm' }
  | {
      type: 'session:conversation-id-ack'
      sessionId: string
      conversationId: string
      revision: number
    }
  | {
      type: 'session:submitText'
      data: string
      submissionId?: string
      submissionContext?: SubmissionContext
    }
  | {
      type: 'session:submission-action'
      id: string
      action: 'cancel' | 'push' | 'interrupt' | 'steer' | 'close-dialog' | 'dismiss'
      dialogEpoch?: string
    }
  | { type: 'session:resize'; cols: number; rows: number }
  | { type: 'session:drawn'; total: number }
  | {
      type: 'mcp:response'
      executorId?: string
      taskOwner?: string
      sessionId?: string
      requestId: string
      result: unknown
      /** Durations on this host, read by the server's per-call trace. */
      timing?: import('../../../server/src/shared/mcp-timing').ClientTiming
    }
  | {
      type: 'mcp:denied'
      executorId?: string
      taskOwner?: string
      sessionId?: string
      requestId: string
      reason: string
    }
  | {
      type: 'elicitation:response'
      requestId: string
      action: 'accept' | 'deny' | 'dismiss'
      content?: Record<string, unknown>
    }
  | {
      type: 'session:resume'
      workspacePermission?: ChatPermissionPolicy
      hookSyncFailed?: boolean
      codexHookProtocol?: 1
      noSpawnOnNotFound?: boolean
      token: string
      conversationId: string
      cwd?: string
      cols?: number
      rows?: number
      protocolVersion?: number
      history?: { mode: 'paged' }
      engine?: AgentEngine
      /** The hook upload is still running: history now, the CLI after
       *  `session:config-ready`. */
      configPending?: true
      configOnAttach?: true
    }
  /** The hook upload of a `configPending` resume finished. */
  | { type: 'session:config-ready'; attachId?: string; hookSyncFailed: boolean; codexHookProtocol: 1 }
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
  | { type: 'session:workspace-permission'; sessionId: string; mode: ChatPermissionPolicy }
  | { type: 'session:change-effort'; effort: string }
  | { type: 'session:change-model'; model: string; basePrompt?: string }
  | {
      type: 'session:switch-engine'
      engine: AgentEngine
      model: string
      basePrompt?: string
      shownTurn?: unknown
    }
  | { type: 'session:update-base-prompt'; basePrompt: string }
  | { type: 'session:delete-data'; conversationId: string }
  | {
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
  | {
      type: 'mcp:register-external-content'
      resources: Array<{
        uri: string
        name: string
        description?: string
        mimeType?: string
        serverId: string
        rawUri: string
      }>
      resourceTemplates: Array<{
        uriTemplate: string
        name: string
        description?: string
        mimeType?: string
        serverId: string
        rawUriTemplate: string
      }>
      prompts: Array<{
        name: string
        description?: string
        arguments?: unknown[]
        serverId: string
        rawName: string
      }>
    }

// Server → VSIX bridge host
export type ServerMessage =
  | {
      type: 'session:claude-permissions'
      sessionId: string
      available: string[]
      selected?: string
      requested?: string
      reason?: string
    }
  | {
      type: 'session:delete-result'
      conversationId: string
      ok: boolean
      error?: string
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
      sessionId: string
      requestId: string
      accepted: boolean
    }
  | { type: 'session:resume-not-found' }
  | { type: 'session:config-request'; attachId: string }
  | {
      type: 'session:codex-collaboration'
      sessionId: string
      codexCollaboration: NonNullable<TabInfo['codexCollaboration']>
    }
  | {
      type: 'session:created'
      sessionEndProtocol?: 1
      codexCollaboration?: TabInfo['codexCollaboration']
      mcpTaskOwner?: string
      resumeNotFound?: boolean
      sessionId: string
      effort?: string
      model?: string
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
      sessionEndProtocol?: 1
      codexCollaboration?: TabInfo['codexCollaboration']
      mcpTaskOwner?: string
      resumeNotFound?: boolean
      sessionId: string
      effort?: string
      model?: string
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
  | { type: 'session:output'; data: string; total?: number }
  | { type: 'session:closing'; sessionId: string }
  | { type: 'session:closed'; sessionId: string; outcome: 'success' | 'error' | 'unacknowledged' }
  | { type: 'session:exit'; code: number; sessionId: string }
  | {
      type: 'session:error'
      error: string
      fatal?: boolean
      configurationRejected?: boolean
      /** The server stops the session and relays its SessionEnd on this
       *  socket first; session:closed ends it (sessionEndProtocol 1). */
      awaitClosed?: true
      /** `false`: the same start would be refused again (signed-out or
       *  disabled engine); no automatic retry until the user retries. */
      retry?: false
    }
  | {
      type: 'mcp:call'
      permissionHook?: boolean
      taskCompletionHook?: boolean
      taskCreationHook?: boolean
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
      type: 'jsonl:entries'
      entries: unknown[]
      sessionId?: string
      conversationId?: string
      revision?: number
    }
  | {
      type: 'jsonl:status'
      sessionId?: string
      conversationId?: string
      revision?: number
      status: string
      filePath?: string
      error?: string
      compacted?: boolean
      replayComplete?: boolean
      fileHead?: string
      fileSize?: number
      replayProgress?: { sent: number; total: number }
      segmentIndex?: { boundaries: { ts: string; turnStart?: string }[]; counts: number[] }
    }
  | {
      type: 'jsonl:segment-response'
      fromTs: string
      toTs: string
      records: unknown[]
      beforePos?: number
      nextPos?: number
    }
  | {
      type: 'elicitation:request'
      requestId: string
      toolName: string
      message: string
      requestedSchema?: Record<string, unknown>
      /** A tool waits for the person's permission (Allow / Always / Deny). */
      permission?: { input: Record<string, unknown>; always: boolean }
    }  | {
      /** The server no longer asks this request: the client withdraws its card. */
      type: 'elicitation:resolved'
      requestId: string
    }
  | {
      type: 'session:agent-spawned'
      parentSessionId: string
      childSessionId: string
      agentName: string
      description: string
    }
  | { type: 'session:tree-update'; tree: unknown[] }
  | {
      type: 'session:restarted'
      engineNotice?: string
      codexCollaboration?: TabInfo['codexCollaboration']
      mcpTaskOwner?: string
      sessionId: string
      effort?: string
      model?: string
      /** Set when the chat moved to another engine (session:switch-engine). */
      engine?: AgentEngine
      engineSwitch?: import('./engine-switch-timing').EngineSwitchTiming
    }
  /** The engine switch was refused; the chat keeps running as it was. */
  | { type: 'session:engine-switch-failed'; error: string }
  // Горячая смена модели (/model в живой PTY) — sessionId прежний, без реплея.
  | {
      type: 'session:model-changed'
      sessionId: string
      effort?: string
      model?: string
      /** Горячая смена: PTY не перезапускался, консоль чистить нечего.
       *  Сервер старого образца поля не шлёт — это настоящий перезапуск. */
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
  | { type: 'session:title'; title: string }
  | { type: 'session:usage'; sessionId: string; usage: unknown }
  | {
      type: 'session:conversation-id'
      sessionId: string
      conversationId: string
      revision?: number; continues?: string // continues: the identity of this chat it takes over (its history entry)
    }
  | import('../../../webview/shared/session-activity').SessionActivityFrame
  | {
      type: 'jsonl:download-response'
      content: string | null
      fileName: string | null
      error?: string
    }
  | ({
      type: 'session:submission'
      sessionId: string
    } & SubmissionUpdate)
  | { type: 'session:handoff'; sessionId: string; transferable: string[] }
  | { type: 'jsonl:download-begin'; fileName: string | null; total: number }
  | { type: 'jsonl:download-chunk'; chunk: string; sent: number; total: number }
  | { type: 'jsonl:download-end'; fileName: string | null; total: number }
  | {
      type: 'hook:execute'
      requestId: string
      sessionId: string
      hookId: string
      event: string
      command: string
      args?: string[]
      pluginId?: string
      shell?: 'bash' | 'powershell' | 'sh' | 'zsh'
      cwd?: string
      env?: Record<string, string>
      payload: Record<string, unknown>
      timeoutMs?: number
    }
  | {
      type: 'streaming:entry'
      sessionId: string
      entry: Record<string, unknown>
    }
  | {
      type: 'streaming:delta'
      sessionId: string
      msgId: string
      blockIdx: number
      appendText: string
      kind: 'text' | 'thinking'
    }
  | {
      type: 'streaming:status'
      sessionId: string
      code: number
      retryAfterMs?: number
    }
