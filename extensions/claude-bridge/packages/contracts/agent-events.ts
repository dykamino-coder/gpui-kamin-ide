// ============================================================================
// Normalized agent event model — engine-neutral chat stream.
//
// Claude sessions keep their native JSONL transcript (jsonl-types.ts); a
// non-Claude engine is projected into THIS model instead of forging Claude
// JSONL, so the webview can render either without one pretending to be the
// other. Events are append-only and keyed by stable item ids: a `*.delta`
// event may be followed by the final event for the same id, which replaces
// the accumulated deltas.
// ============================================================================

export type AgentEngineId = 'claude' | 'codex' | 'antigravity'

export interface AgentTokenUsage {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  /** Input written to the provider's prompt cache (0 when none is reported). */
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}

export interface AgentToolRef {
  /** `mcp` = Bridge MCP tool; `dynamic` = client-registered tool; `builtin` = engine-native tool. */
  source: 'mcp' | 'dynamic' | 'builtin'
  server?: string
  name: string
}

export type AgentToolOutput =
  { type: 'text'; text: string } | { type: 'image'; url: string } | { type: 'json'; value: unknown }

export interface AgentErrorInfo {
  message: string
  details?: string
}

interface Base {
  /** Engine thread/conversation id. */
  threadId: string
  /** Milliseconds since epoch when the engine reported it, else when Bridge saw it. */
  at: number
}

export type AgentEvent = Base &
  (
    | { kind: 'session.started'; engine: AgentEngineId; model: string | null; resumed: boolean }
    | { kind: 'session.title'; title: string; source: 'custom' | 'ai' }
    /** Earlier frames were omitted; consumers must reread authoritative history. */
    | { kind: 'stream.gap'; droppedEvents: number }
    | { kind: 'turn.started'; turnId: string; requestedModel?: string | null }
    | { kind: 'turn.requestAccepted'; turnId: string; requestedModel?: string | null; requestedEffort: string | null; clientUserMessageId?: string }
    | {
        kind: 'turn.completed'
        turnId: string
        status: 'completed' | 'interrupted' | 'failed'
        error?: AgentErrorInfo
        /** The engine already reported this error for the turn (a final `notice`):
         *  a turn's error is shown and counted once. */
        errorReported?: boolean
        durationMs?: number
      }
    | { kind: 'message.user'; id: string; turnId: string; text: string; media?: Array<{ type: 'image'; url: string }> }
    | { kind: 'image.started'; id: string; turnId: string }
    | { kind: 'message.assistant.delta'; id: string; turnId: string; delta: string }
    | {
        kind: 'message.assistant'
        id: string
        turnId: string
        text: string
        image?: import('./jsonl-types.js').ImageBlock
        /** The plan a Plan-mode turn proposes for approval (codex `plan` item). */
        plan?: true
      }
    | {
        kind: 'reasoning.delta'
        id: string
        turnId: string
        channel: 'summary' | 'content'
        index: number
        delta: string
      }
    | { kind: 'reasoning'; id: string; turnId: string; summary: string[]; content: string[]; durationMs?: number }
    | { kind: 'tool.started'; id: string; turnId: string; tool: AgentToolRef; input: unknown }
    | {
        kind: 'tool.completed'
        id: string
        turnId: string
        tool: AgentToolRef
        input: unknown
        status: 'completed' | 'failed' | 'declined'
        output: AgentToolOutput[]
        error?: string
        durationMs?: number
        /** When the call began (`at` is its end); absent when the engine did not say. */
        startedAt?: number
      }
    /** The engine began compacting the context (the compaction item started). */
    | { kind: 'context.compacting'; turnId: string; id?: string; trigger?: 'manual' | 'auto' }
    | { kind: 'context.compaction'; turnId: string; id?: string; trigger?: 'manual' | 'auto' }
    | {
        kind: 'usage'
        turnId: string
        total: AgentTokenUsage
        last: AgentTokenUsage
        contextWindow: number | null
      }
    | { kind: 'model.rerouted'; turnId: string; from: string; to: string; reason: string }
    | {
        kind: 'notice'
        activity?: { thread: string; kind: string; id: string; who: string }
        imageId?: string
        level: 'info' | 'warning' | 'error'
        message: string
        turnId?: string
        willRetry?: boolean
        /** About the engine's own setup (its configuration, a deprecation), not this chat: diagnostics, no chat row. */
        setup?: true
      }
    /** An engine item Bridge does not render yet; surfaced instead of silently dropped. */
    | { kind: 'item.unsupported'; id?: string; turnId: string; itemType: string }
    | { kind: 'session.exited'; code: number | null; signal: string | null; reason?: string }
  )

export type AgentEventKind = AgentEvent['kind']
