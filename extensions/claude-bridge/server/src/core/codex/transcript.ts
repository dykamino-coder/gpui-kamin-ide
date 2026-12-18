// ============================================================================
// Normalized codex events → Bridge transcript entries (JsonlEntry shape).
//
// Owner decision: a codex session gets its own Bridge transcript in the same
// entry format the viewer, watcher, pagination, mirror and export already
// consume, marked `engine: "codex"` on every line. It is a projection of
// completed items, not a forged Claude CLI file: codex's rollout stays the
// source of truth for resume, and live deltas travel as streaming frames.
// Tool names follow the MCP convention the viewer strips (`mcp__<server>__X`).
// ============================================================================

import type { AgentEvent, AgentToolOutput, AgentToolRef } from '@kamin/bridge-contracts/agent-events'
import {
  ENGINE_CONTEXT_SUBTYPE,
  ENGINE_USAGE_SUBTYPE,
  engineContextFact,
  type EngineContextFact,
} from '@kamin/bridge-contracts/engine-accounting'
import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { projectActivity, spawnedAgent } from './agent-activity'
import { codexImageBlock } from './codex-media'
import { noteRowFields } from '../hooks/turn-end'

/** System entry with one model response's token usage (no content, not drawn). */
const CODEX_USAGE_SUBTYPE = ENGINE_USAGE_SUBTYPE

/** codex's count of its context window in a token report: the last response's
 *  total tokens (codex-rs TokenUsage::tokens_in_context_window) of
 *  model_context_window. A report with no tokens (codex's own is_zero) says
 *  nothing about the window: null, not zero. */
export function codexContextFact(event: Extract<AgentEvent, { kind: 'usage' }>): EngineContextFact | null {
  const tokens = event.last?.totalTokens
  if (!(typeof tokens === 'number' && tokens > 0)) return null
  return engineContextFact(tokens, event.contextWindow)
}

export interface CodexUsage {
  input_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  output_tokens: number
  reasoning_output_tokens: number
}

export type CodexTranscriptEntry = JsonlEntry & {
  engine: 'codex'
  /** System entry kind, as in Claude transcripts (`compact_boundary`, …). */
  subtype?: string
  level?: 'info' | 'warning' | 'error'
  error?: string // an error row's kind in Claude's vocabulary (noteRowFields)
  /** CODEX_USAGE_SUBTYPE entries: the model and the response's tokens. */
  model?: string
  usage?: CodexUsage
  contextWindow?: number
  /** ENGINE_CONTEXT_SUBTYPE entries: codex's count of its window. */
  contextTokens?: number
  requestedEffort?: string | null
  turnId?: string
}

/** Built-in tools use the same viewer names as the other engines. */
const BUILTIN_TOOL_NAMES: Record<string, string> = {
  web_search: 'WebSearch',
  command: 'Bash',
  // A subagent spawn reads like Claude's Agent tool in the chat.
  'agent:spawnAgent': 'Agent',
}

function toolName(tool: AgentToolRef): string {
  if (tool.source === 'builtin') return BUILTIN_TOOL_NAMES[tool.name] ?? tool.name
  return `mcp__${tool.server ?? 'dynamic'}__${tool.name}`
}

function resultContent(output: AgentToolOutput[], error?: string): string | ContentBlock[] {
  const blocks: ContentBlock[] = output.map((o) =>
    o.type === 'text'
      ? { type: 'text', text: o.text }
      : o.type === 'image'
        ? codexImageBlock(o.url)
        : { type: 'text', text: JSON.stringify(o.value) },
  )
  if (error) blocks.push({ type: 'text', text: `Error: ${error}` })
  return blocks.length ? blocks : ''
}

export class CodexTranscriptProjector {
  private parent: string | null
  private model: string | undefined

  /** `parentUuid` continues an existing transcript (resume). */
  constructor(
    private readonly cwd?: string,
    parentUuid: string | null = null,
  ) {
    this.parent = parentUuid
  }

  resetParent(parent: string | null): void {
    this.parent = parent
  }

  /** The model the next turn runs on (a model change in the chat). */
  setModel(model: string | null): void {
    this.model = model ?? undefined
  }

  /** Entries to append for one event, in order. */
  project(event: AgentEvent): CodexTranscriptEntry[] {
    switch (event.kind) {
      case 'session.started':
        this.model = event.model ?? undefined
        return []
      case 'session.title': {
        const isCustom = event.source === 'custom'
        return [
          {
            type: isCustom ? 'custom-title' : 'ai-title',
            uuid: `title:${event.source}:${event.at}:${event.title}`,
            parentUuid: this.parent,
            timestamp: new Date(event.at).toISOString(),
            sessionId: event.threadId,
            engine: 'codex',
            ...(isCustom ? { customTitle: event.title } : { aiTitle: event.title }),
          } as CodexTranscriptEntry,
        ]
      }
      case 'model.rerouted':
        this.model = event.to
        return [this.system(event, `Model rerouted from ${event.from} to ${event.to} (${event.reason})`, 'info')]
      case 'message.user': {
        const content: string | ContentBlock[] = event.media?.length
          ? [
              ...(event.text ? [{ type: 'text' as const, text: event.text }] : []),
              ...event.media.map((m) => codexImageBlock(m.url)),
            ]
          : event.text
        return [this.entry(event, event.id, 'user', { role: 'user', content })]
      }
      case 'message.assistant':
        return [this.assistant(event, event.id, event.image ? [event.image] : [{ type: 'text', text: event.text }])]
      case 'reasoning': {
        const text = (event.summary.length ? event.summary : event.content).join('\n\n')
        if (!text) return []
        const row = this.assistant(event, event.id, [{ type: 'thinking', thinking: text }])
        if (typeof event.durationMs === 'number' && Number.isFinite(event.durationMs) && event.durationMs >= 0) {
          row.thinkingDurationMs = event.durationMs
        }
        return [row]
      }
      case 'tool.completed': {
        const name = toolName(event.tool)
        const input = (event.input && typeof event.input === 'object' ? event.input : { value: event.input }) as Record<
          string,
          unknown
        >
        const failed = event.status !== 'completed'
        return [
          this.assistant(event, `${event.id}:tool_use`, [{ type: 'tool_use', id: event.id, name, input }]),
          this.entry(event, `${event.id}:tool_result`, 'user', {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: event.id,
                // Only an error Codex names is added: its bare status ("failed")
                // says nothing the is_error flag does not, and read as the
                // tool's own last line ("Error: failed").
                content: resultContent(event.output, failed ? event.error : undefined),
                ...(failed ? { is_error: true } : spawnedAgent(event)),
              },
            ],
          }),
        ]
      }
      case 'usage': {
        const e = this.usage(event)
        if (!e) return []
        const context = this.context(event)
        return context ? [e, context] : [e]
      }
      case 'turn.requestAccepted': {
        const parent = this.parent
        const entry = this.entry(
          event,
          `turn-request:${event.turnId}:${event.clientUserMessageId ?? 'start'}`,
          'system',
        )
        this.parent = parent
        entry.subtype = 'codex_turn_request'
        entry.turnId = event.turnId
        entry.requestedEffort = event.requestedEffort
        return [entry]
      }
      case 'context.compaction': {
        const e = this.system(event, 'Conversation compacted', 'info', event.id)
        e.subtype = 'compact_boundary'
        // app-server contextCompaction has no plaintext summary. Its encrypted
        // replacement does not remove original messages/tools from the rollout;
        // native continuation transfers those originals, not this summary.
        e.compactMetadata = { trigger: event.trigger ?? 'auto', contextExport: 'unavailable' }
        return [e]
      }
      case 'turn.completed':
        if (event.status === 'interrupted') {
          const e = this.system(event, 'Interrupted by user', 'info')
          e.interruptedByUser = true
          return [e]
        }
        if (event.status === 'failed') {
          // The same error already shows as this turn's error notice.
          if (event.errorReported) return []
          const msg = event.error?.message ?? 'Turn failed'
          const detail = event.error?.details?.trim()
          return [this.system(event, detail ? `${msg}\n${detail}` : msg, 'error')]
        }
        return []
      case 'notice':
        // Retried errors are transient; the final outcome arrives as turn.completed.
        if (event.level === 'error' && event.willRetry) return []
        return projectActivity(this, event, () => this.system(event, event.message, event.level))
      case 'item.unsupported':
        return [this.system(event, `Unsupported codex item: ${event.itemType}`, 'warning')]
      default:
        return []
    }
  }

  private entry(
    event: AgentEvent,
    uuid: string,
    type: 'user' | 'assistant' | 'system',
    message?: JsonlEntry['message'],
  ): CodexTranscriptEntry {
    const entry: CodexTranscriptEntry = {
      type,
      uuid,
      parentUuid: this.parent,
      timestamp: new Date(event.at).toISOString(),
      sessionId: event.threadId,
      engine: 'codex',
      ...('turnId' in event ? { turnId: event.turnId } : {}),
      ...(this.cwd ? { cwd: this.cwd } : {}),
      ...(message ? { message } : {}),
    }
    this.parent = uuid
    return entry
  }

  private assistant(event: AgentEvent, uuid: string, content: ContentBlock[]): CodexTranscriptEntry {
    const id = 'id' in event ? event.id : uuid
    return this.entry(event, uuid, 'assistant', {
      role: 'assistant',
      id,
      content,
      ...(this.model ? { model: this.model } : {}),
    })
  }

  /** One model response's tokens (codex `last`), in the Claude usage shape the
   *  accounting reads. codex counts cached reads and cache writes inside
   *  inputTokens, Claude reports them beside it, so they are split out. The
   *  uuid is keyed by the thread's running total: a usage update codex repeats
   *  (resume) maps to the same row instead of a second response. */
  private usage(event: Extract<AgentEvent, { kind: 'usage' }>): CodexTranscriptEntry | null {
    const u = event.last
    if (!(u.totalTokens > 0)) return null
    const cacheRead = Math.max(0, u.cachedInputTokens)
    const cacheWrite = Math.max(0, u.cacheWriteInputTokens ?? 0)
    // Bookkeeping, not conversation: it hangs off the chain without becoming
    // the parent of the next entry, so the chat's parent chain is unchanged.
    const parent = this.parent
    const e = this.entry(event, `usage:${event.turnId}:${event.total.totalTokens}`, 'system')
    this.parent = parent
    e.subtype = CODEX_USAGE_SUBTYPE
    e.model = this.model
    e.usage = {
      input_tokens: Math.max(0, u.inputTokens - cacheRead - cacheWrite),
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
      output_tokens: Math.max(0, u.outputTokens),
      reasoning_output_tokens: Math.max(0, u.reasoningOutputTokens),
    }
    if (event.contextWindow) e.contextWindow = event.contextWindow
    return e
  }

  /** codex's own count of its context window after a response: the last
   *  response's total tokens of the model's window (codex-rs TokenUsage::
   *  tokens_in_context_window, what its TUI shows), the fact every engine
   *  records (ENGINE_CONTEXT_SUBTYPE). A report codex repeats maps to the
   *  same line. */
  private context(event: Extract<AgentEvent, { kind: 'usage' }>): CodexTranscriptEntry | null {
    const fact = codexContextFact(event)
    if (!fact) return null
    const parent = this.parent
    const e = this.entry(event, `context:${event.turnId}:${event.total.totalTokens}`, 'system')
    this.parent = parent
    e.subtype = ENGINE_CONTEXT_SUBTYPE
    e.contextTokens = fact.tokens
    if (fact.window !== null) e.contextWindow = fact.window
    return e
  }

  private system(
    event: AgentEvent,
    text: string,
    level: 'info' | 'warning' | 'error',
    id?: string,
  ): CodexTranscriptEntry {
    const e = this.entry(event, id ?? `${event.kind}:${event.at}:${this.parent ?? 'root'}`, 'system')
    return Object.assign(e, noteRowFields(level, text))
  }
}
