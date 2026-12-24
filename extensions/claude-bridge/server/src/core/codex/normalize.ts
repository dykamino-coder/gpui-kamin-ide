// ============================================================================
// codex app-server notifications → normalized AgentEvent stream.
//
// Pure projection (no I/O) so it is tested against recorded protocol traces.
// The item lifecycle is item/started → deltas → item/completed; `completed`
// carries the authoritative final content. Notifications Bridge does not
// render (rate limits, MCP startup status, remote control…) produce nothing;
// an item type it does not know produces `item.unsupported` rather than
// disappearing.
// ============================================================================

import type { AgentEvent, AgentTokenUsage } from '@kamin/bridge-contracts/agent-events'
import type { ItemNotification, TokenUsageBreakdown, Turn } from './protocol'
import { GeneratedImages } from './generated-images'
import { ItemStarts } from './item-starts'
import { normalizeItem } from './normalize-items'

export { SESSION_CONTEXT_OPEN } from './normalize-items'

type Ev = AgentEvent

function usage(u: TokenUsageBreakdown): AgentTokenUsage {
  return {
    totalTokens: u.totalTokens,
    inputTokens: u.inputTokens,
    cachedInputTokens: u.cachedInputTokens,
    cacheWriteInputTokens: u.cacheWriteInputTokens ?? 0,
    outputTokens: u.outputTokens,
    reasoningOutputTokens: u.reasoningOutputTokens,
  }
}

function turnStatus(turn: Turn): 'completed' | 'interrupted' | 'failed' {
  return turn.status === 'interrupted' || turn.status === 'failed' ? turn.status : 'completed'
}

export class CodexEventNormalizer {
  private readonly images = new GeneratedImages()
  private readonly starts = new ItemStarts()
  /** The last final error notice of each open turn. codex reports a turn-failing
   *  error as an `error` notification and again as the failed turn's error. */
  private readonly turnErrors = new Map<string, string>()
  /** Turns started and not completed: a warning outside every turn is about the engine's setup. */
  private readonly running = new Set<string>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Maps one server notification to zero or more normalized events. */
  normalize(method: string, params: unknown, emittedAtMs?: unknown): Ev[] {
    const p = (params ?? {}) as Record<string, any>
    const threadId = typeof p.threadId === 'string' ? p.threadId : (p.thread?.id ?? '')
    const at = typeof emittedAtMs === 'number' ? emittedAtMs : this.now()
    const base = { threadId, at }
    switch (method) {
      case 'thread/started': {
        const name = typeof p.thread?.name === 'string' ? p.thread.name.trim() : ''
        return name ? [{ ...base, kind: 'session.title', title: name, source: 'ai' }] : []
      }
      case 'thread/name/updated': {
        const raw = typeof p.threadName === 'string' ? p.threadName : typeof p.name === 'string' ? p.name : ''
        const name = raw.trim()
        return name ? [{ ...base, kind: 'session.title', title: name, source: 'ai' }] : []
      }
      case 'turn/started':
        this.running.add(p.turn.id)
        return [{ ...base, kind: 'turn.started', turnId: p.turn.id }]
      case 'turn/completed': {
        const turn = p.turn as Turn
        const ev: Ev = { ...base, kind: 'turn.completed', turnId: turn.id, status: turnStatus(turn) }
        const reported = this.turnErrors.get(turn.id)
        this.running.delete(turn.id)
        this.turnErrors.delete(turn.id)
        if (turn.error) {
          ev.error = {
            message: turn.error.message,
            ...(turn.error.additionalDetails ? { details: turn.error.additionalDetails } : {}),
          }
          if (reported === turn.error.message && !turn.error.additionalDetails) ev.errorReported = true
        }
        if (typeof turn.durationMs === 'number') ev.durationMs = turn.durationMs
        return [ev]
      }
      case 'rawResponseItem/completed':
        return p.item?.type === 'image_generation_call' ? this.images.complete(p.item, p.turnId, base) : []
      case 'item/started':
      case 'item/completed':
        if (p.item?.type === 'imageGeneration')
          return method === 'item/completed'
            ? this.images.complete(p.item, p.turnId, base)
            : typeof p.item.id === 'string' && p.item.id
              ? [{ ...base, kind: 'image.started', id: p.item.id, turnId: p.turnId }]
              : []
        return normalizeItem(method === 'item/completed', p as ItemNotification, base, this.starts)
      case 'item/agentMessage/delta':
        return [{ ...base, kind: 'message.assistant.delta', id: p.itemId, turnId: p.turnId, delta: p.delta }]
      case 'item/reasoning/summaryTextDelta':
        return [
          {
            ...base,
            kind: 'reasoning.delta',
            id: p.itemId,
            turnId: p.turnId,
            channel: 'summary',
            index: p.summaryIndex ?? 0,
            delta: p.delta,
          },
        ]
      case 'item/reasoning/textDelta':
        return [
          {
            ...base,
            kind: 'reasoning.delta',
            id: p.itemId,
            turnId: p.turnId,
            channel: 'content',
            index: p.contentIndex ?? 0,
            delta: p.delta,
          },
        ]
      case 'thread/tokenUsage/updated':
        return [
          {
            ...base,
            kind: 'usage',
            turnId: p.turnId,
            total: usage(p.tokenUsage.total),
            last: usage(p.tokenUsage.last),
            contextWindow: p.tokenUsage.modelContextWindow ?? null,
          },
        ]
      // Deprecated twin of the contextCompaction item; the item is authoritative.
      case 'thread/compacted':
        return []
      case 'model/rerouted':
        return [
          {
            ...base,
            kind: 'model.rerouted',
            turnId: p.turnId,
            from: p.fromModel,
            to: p.toModel,
            reason: String(p.reason),
          },
        ]
      case 'error':
        if (!p.willRetry && typeof p.turnId === 'string' && p.turnId)
          this.turnErrors.set(p.turnId, p.error?.message ?? 'codex error')
        return [
          {
            ...base,
            kind: 'notice',
            level: 'error',
            message: p.error?.message ?? 'codex error',
            ...(p.turnId ? { turnId: p.turnId } : {}),
            willRetry: Boolean(p.willRetry),
          },
        ]
      case 'warning':
      case 'configWarning':
      case 'deprecationNotice': {
        // Configuration and deprecation notices, and a warning at thread start or resume (such as the
        // under-development features one), are about the engine's setup, not the chat.
        const setup = method !== 'warning' || this.running.size === 0
        return typeof p.message === 'string' || typeof p.summary === 'string'
          ? [
              {
                ...base,
                kind: 'notice',
                level: 'warning',
                message: p.message ?? p.summary,
                ...(setup ? { setup: true } : {}),
              },
            ]
          : []
      }
      default:
        return []
    }
  }
}
