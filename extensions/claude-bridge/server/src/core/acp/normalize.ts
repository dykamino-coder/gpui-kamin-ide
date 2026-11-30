// ============================================================================
// ACP client events → Bridge's engine-neutral AgentEvent stream: the one
// place that knows the ACP shape. Everything after it — the transcript
// projector (codex/transcript.ts, shared with codex), the unified log, the
// live streaming frames — sees only AgentEvent.
//
// ACP streams chunks without ids or turn ids of its own:
// - a turn opens with `prompt()` (the prompt the client sent) and gets a
//   Bridge turn id;
// - consecutive chunks of one message (same kind, same messageId) are one
//   item: each chunk goes out as a delta for live display, and the joined
//   text as the final item when the message closes (another kind arrives,
//   the turn ends, the agent exits);
// - a tool call becomes `tool.completed` once it completes or fails; calls
//   still open when the turn ends are closed as failed.
// Item ids carry a per-normalizer nonce: agents reuse ids such as `call_1`
// across sessions and restarts, and the unified log drops a uuid it holds.
//
// Raw tool input and output from the agent are untrusted: deeper than
// MAX_RAW_DEPTH or larger than MAX_RAW_CHARS once serialized, they are
// replaced by a truncated string before anything stores them.
//
// `usage` is not mapped: ACP v1 reports context occupancy (`used`/`size`),
// not per-response tokens, and an accounting row from it would invent spend.
// Replayed history (`session/load`) is mapped only when the caller says the
// transcript does not hold the conversation yet.
// ============================================================================

import { randomBytes } from 'node:crypto'
import type { AgentEvent, AgentToolOutput } from '../../shared/agent-events'
import type { AcpEvent } from './events'
import type { ContentBlock, StopReason } from './protocol'

export const MAX_RAW_DEPTH = 32
export const MAX_RAW_CHARS = 256 * 1024

type Sink = (event: AgentEvent) => void

interface OpenMessage {
  kind: 'agent' | 'user' | 'thought'
  sessionId: string
  messageId: string | undefined
  id: string
  parts: string[]
}

interface OpenTool {
  sessionId: string
  id: string
  name: string
  input: unknown
  content: unknown[] | undefined
  output: unknown
}

function depthWithin(value: unknown, limit: number): boolean {
  // Iterative: a hostile payload must not overflow the stack here either.
  const stack: Array<[unknown, number]> = [[value, 0]]
  while (stack.length) {
    const [v, d] = stack.pop()!
    if (v === null || typeof v !== 'object') continue
    if (d >= limit) return false
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push([child, d + 1])
  }
  return true
}

/** Raw agent data within the depth and size bounds, or a truncated string. */
export function boundRaw(value: unknown): unknown {
  if (value === undefined || value === null || typeof value !== 'object') {
    return typeof value === 'string' && value.length > MAX_RAW_CHARS
      ? `${value.slice(0, MAX_RAW_CHARS)}… [truncated ${value.length - MAX_RAW_CHARS} chars]`
      : value
  }
  if (!depthWithin(value, MAX_RAW_DEPTH)) return `[omitted: nested deeper than ${MAX_RAW_DEPTH} levels]`
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    return '[omitted: not serializable]'
  }
  return text.length > MAX_RAW_CHARS
    ? `${text.slice(0, MAX_RAW_CHARS)}… [truncated ${text.length - MAX_RAW_CHARS} chars]`
    : value
}

function contentText(block: ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text
    case 'resource_link':
      return `[${block.name}](${block.uri})`
    case 'resource': {
      const r = block.resource as { uri?: unknown; text?: unknown }
      return typeof r.text === 'string' ? r.text : `[resource ${String(r.uri ?? '')}]`
    }
    default:
      return `[${block.type}]`
  }
}

function toolOutput(tool: OpenTool): AgentToolOutput[] {
  const out: AgentToolOutput[] = []
  for (const raw of tool.content ?? []) {
    const item = raw as { type?: string; content?: ContentBlock; path?: string; terminalId?: string }
    if (item.type === 'content' && item.content) {
      out.push(
        item.content.type === 'image' && typeof item.content.uri === 'string'
          ? { type: 'image', url: item.content.uri }
          : { type: 'text', text: contentText(item.content) },
      )
    } else if (item.type === 'diff') out.push({ type: 'text', text: `Edited ${item.path ?? ''}` })
    else if (item.type === 'terminal') out.push({ type: 'text', text: `[terminal ${item.terminalId ?? ''}]` })
  }
  if (out.length === 0 && tool.output !== undefined) {
    out.push(
      typeof tool.output === 'string' ? { type: 'text', text: tool.output } : { type: 'json', value: tool.output },
    )
  }
  return out
}

export interface AcpNormalizerOptions {
  /** Map `replay` events (history from session/load). Default false: the
   *  transcript already holds what the agent replays. */
  mapReplay?: boolean
  now?: () => number
  /** Item id prefix; default random per normalizer. */
  nonce?: string
}

export class AcpEventNormalizer {
  private readonly nonce: string
  private readonly now: () => number
  private readonly mapReplay: boolean
  private seq = 0
  private turnSeq = 0
  /** The open turn per session (ACP has no turn ids). */
  private readonly turns = new Map<string, string>()
  private open: OpenMessage | undefined
  private readonly tools = new Map<string, OpenTool>()

  constructor(options: AcpNormalizerOptions = {}) {
    this.nonce = options.nonce ?? randomBytes(6).toString('hex')
    this.now = options.now ?? Date.now
    this.mapReplay = options.mapReplay ?? false
  }

  /** The prompt the client sent: opens the session's turn. */
  prompt(sessionId: string, prompt: readonly ContentBlock[], sink: Sink): void {
    this.closeMessage(sink)
    const turnId = `${this.nonce}:turn:${++this.turnSeq}`
    this.turns.set(sessionId, turnId)
    const at = this.now()
    sink({ threadId: sessionId, at, kind: 'turn.started', turnId })
    sink({
      threadId: sessionId,
      at,
      kind: 'message.user',
      id: this.id('user'),
      turnId,
      text: prompt.map(contentText).join('\n'),
    })
  }

  /** Events for one client event go to `sink`, in order. */
  normalize(event: AcpEvent, sink: Sink): void {
    if ('replay' in event && event.replay && !this.mapReplay) return
    switch (event.kind) {
      case 'message':
        // Live user chunks echo the prompt `prompt()` already recorded.
        if (event.role === 'user' && !event.replay) return
        this.chunk(event.sessionId, event.role, event.messageId, event.content, sink)
        return
      case 'thought':
        this.chunk(event.sessionId, 'thought', event.messageId, event.content, sink)
        return
      case 'tool.started': {
        this.closeMessage(sink)
        const tool: OpenTool = {
          sessionId: event.sessionId,
          id: `${this.nonce}:${event.toolCallId}`,
          name: event.toolKind,
          input: boundRaw(event.input),
          content: event.content,
          output: undefined,
        }
        this.tools.set(event.toolCallId, tool)
        sink({
          threadId: event.sessionId,
          at: this.now(),
          kind: 'tool.started',
          id: tool.id,
          turnId: this.turnOf(event.sessionId),
          tool: { source: 'builtin', name: tool.name },
          input: tool.input,
        })
        if (event.status === 'completed' || event.status === 'failed') {
          this.finishTool(event.sessionId, event.toolCallId, event.status === 'failed' ? 'failed' : undefined, sink)
        }
        return
      }
      case 'tool.updated': {
        let tool = this.tools.get(event.toolCallId)
        if (!tool) {
          // An update for a call whose start was not seen (replayed, or lost).
          tool = {
            sessionId: event.sessionId,
            id: `${this.nonce}:${event.toolCallId}`,
            name: 'other',
            input: {},
            content: undefined,
            output: undefined,
          }
          this.tools.set(event.toolCallId, tool)
        }
        if (event.input !== undefined) tool.input = boundRaw(event.input)
        if (event.content !== undefined) tool.content = event.content
        if (event.output !== undefined) tool.output = boundRaw(event.output)
        if (event.status === 'completed' || event.status === 'failed') {
          this.closeMessage(sink)
          this.finishTool(event.sessionId, event.toolCallId, event.status === 'failed' ? 'failed' : undefined, sink)
        }
        return
      }
      case 'plan':
        this.closeMessage(sink)
        sink({
          threadId: event.sessionId,
          at: this.now(),
          kind: 'plan',
          id: this.id('plan'),
          turnId: this.turnOf(event.sessionId),
          entries: event.entries.map((e) => ({ content: e.content, status: e.status })),
        })
        return
      case 'turn.ended':
        this.endTurn(event.sessionId, event.stopReason, sink)
        return
      case 'agent.exited': {
        this.closeMessage(sink)
        // Every session the process served ends with it.
        const sessions = new Set([...this.turns.keys(), ...[...this.tools.values()].map((t) => t.sessionId)])
        for (const sessionId of sessions) {
          this.abandon(sessionId, 'agent exited', sink)
          sink({ threadId: sessionId, at: this.now(), kind: 'session.exited', code: event.code, signal: event.signal })
        }
        this.turns.clear()
        return
      }
      default:
        return
    }
  }

  private id(kind: string): string {
    return `${this.nonce}:${kind}:${++this.seq}`
  }

  private turnOf(sessionId: string): string {
    let turnId = this.turns.get(sessionId)
    if (!turnId) {
      // Output outside a prompt the client sent (replayed history, an agent's own follow-up).
      turnId = `${this.nonce}:turn:${++this.turnSeq}`
      this.turns.set(sessionId, turnId)
    }
    return turnId
  }

  private chunk(
    sessionId: string,
    kind: OpenMessage['kind'],
    messageId: string | undefined,
    content: ContentBlock,
    sink: Sink,
  ): void {
    let open = this.open
    if (!open || open.kind !== kind || open.sessionId !== sessionId || open.messageId !== messageId) {
      this.closeMessage(sink)
      open = this.open = { kind, sessionId, messageId, id: this.id(kind), parts: [] }
    }
    const text = contentText(content)
    open.parts.push(text)
    if (kind === 'user') return
    const base = { threadId: sessionId, at: this.now(), id: open.id, turnId: this.turnOf(sessionId) }
    sink(
      kind === 'agent'
        ? { ...base, kind: 'message.assistant.delta', delta: text }
        : { ...base, kind: 'reasoning.delta', channel: 'content', index: 0, delta: text },
    )
  }

  private closeMessage(sink: Sink): void {
    const open = this.open
    if (!open) return
    this.open = undefined
    const text = open.parts.join('')
    if (!text) return
    const base = { threadId: open.sessionId, at: this.now(), id: open.id, turnId: this.turnOf(open.sessionId) }
    if (open.kind === 'user') sink({ ...base, kind: 'message.user', text })
    else if (open.kind === 'agent') sink({ ...base, kind: 'message.assistant', text })
    else sink({ ...base, kind: 'reasoning', summary: [], content: [text] })
  }

  private finishTool(sessionId: string, toolCallId: string, error: string | undefined, sink: Sink): void {
    const tool = this.tools.get(toolCallId)
    if (!tool) return
    this.tools.delete(toolCallId)
    sink({
      threadId: sessionId,
      at: this.now(),
      kind: 'tool.completed',
      id: tool.id,
      turnId: this.turnOf(sessionId),
      tool: { source: 'builtin', name: tool.name },
      input: tool.input,
      status: error ? 'failed' : 'completed',
      output: toolOutput(tool),
      ...(error ? { error } : {}),
    })
  }

  private endTurn(sessionId: string, stopReason: StopReason, sink: Sink): void {
    this.abandon(sessionId, stopReason === 'cancelled' ? 'cancelled' : 'turn ended before the tool finished', sink)
    this.closeMessage(sink)
    const turnId = this.turnOf(sessionId)
    this.turns.delete(sessionId)
    const at = this.now()
    if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests' || stopReason === 'refusal') {
      const message = stopReason === 'refusal' ? 'The agent refused to continue' : `Turn stopped: ${stopReason}`
      sink({ threadId: sessionId, at, kind: 'notice', level: 'warning', message, turnId })
    }
    sink({
      threadId: sessionId,
      at,
      kind: 'turn.completed',
      turnId,
      status: stopReason === 'cancelled' ? 'interrupted' : 'completed',
    })
  }

  /** Tool calls still open when the turn or the agent ends: closed as failed. */
  private abandon(sessionId: string, reason: string, sink: Sink): void {
    this.closeMessage(sink)
    for (const [toolCallId, tool] of [...this.tools]) {
      if (tool.sessionId === sessionId) this.finishTool(sessionId, toolCallId, reason, sink)
    }
  }
}
