// VSIX bridge host → Server
export type ClientMessage =
  | {
      type: 'session:create'
      token: string
      cwd?: string
      cols?: number
      rows?: number
    }
  | { type: 'session:input'; data: string }
  | {
      type: 'session:submitText'
      data: string
      submissionId?: string
      submissionContext?: import('./submission-queue').SubmissionContext
    }
  | {
      type: 'session:submission-action'
      id: string
      action: 'cancel' | 'push' | 'interrupt' | 'steer' | 'close-dialog' | 'dismiss'
      dialogEpoch?: string
    }
  | { type: 'session:resize'; cols: number; rows: number }
  | {
      type: 'mcp:response'
      sessionId?: string
      requestId: string
      result: unknown
    }
  | {
      type: 'mcp:denied'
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
      token: string
      conversationId: string
      cwd?: string
      cols?: number
      rows?: number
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
  | { type: 'session:change-effort'; effort: string }
  | { type: 'session:change-model'; model: string }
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
  | {
      type: 'mcp:result-ack'
      sessionId: string
      requestId: string
      accepted: boolean
    }
  | {
      type: 'session:created'
      sessionId: string
      effort?: string
      model?: string
      settingsDir?: string
    }
  | { type: 'session:output'; data: string }
  | { type: 'session:exit'; code: number; sessionId: string }
  | { type: 'session:error'; error: string }
  | {
      type: 'mcp:call'
      preparation?: boolean
      requestId: string
      toolName: string
      input: Record<string, unknown>
    }
  | { type: 'jsonl:entries'; entries: unknown[] }
  | { type: 'jsonl:status'; status: string; filePath?: string; error?: string }
  | {
      type: 'elicitation:request'
      requestId: string
      toolName: string
      message: string
      requestedSchema?: Record<string, unknown>
      /** A tool waits for the person's permission (Allow / Always / Deny). */
      permission?: { input: Record<string, unknown>; always: boolean }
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
      sessionId: string
      effort?: string
      model?: string
    }
  | {
      type: 'jsonl:subagent-entries'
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
    }
  | ({
      type: 'session:submission'
      sessionId: string
    } & import('./types').SubmissionUpdate)
  | {
      type: 'session:activity'
      sessionId: string
      rawTitle: string
      isWorking: boolean
    }
  | {
      type: 'jsonl:download-response'
      content: string | null
      fileName: string | null
      error?: string
    }
  | {
      type: 'hook:execute'
      requestId: string
      sessionId: string
      hookId: string
      event: string
      command: string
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
