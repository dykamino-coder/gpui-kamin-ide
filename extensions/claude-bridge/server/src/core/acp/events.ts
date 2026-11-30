// ============================================================================
// What an ACP agent session reports, in Bridge's own neutral words: no agent
// or vendor names, no wire spellings past this file. A later mapper turns
// these into unified-log entries; this stage only produces them.
//
// `replay` marks updates an agent streams while `session/load` restores a
// conversation: history, not a live turn, so a mapper must not write it twice.
// Updates this client does not model arrive as `unknown` with their raw body,
// never dropped silently.
// ============================================================================

import type { ContentBlock, PermissionOption, PermissionOutcome, StopReason } from './protocol'

export type AcpToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | (string & {})

export interface AcpPlanEntry {
  content: string
  priority: string
  status: string
}

interface SessionScoped {
  sessionId: string
  replay: boolean
}

export type AcpSessionEvent = SessionScoped &
  (
    | { kind: 'message'; role: 'agent' | 'user'; messageId?: string; content: ContentBlock }
    | { kind: 'thought'; messageId?: string; content: ContentBlock }
    | {
        kind: 'tool.started'
        toolCallId: string
        title: string
        toolKind: string
        status: AcpToolStatus
        input?: unknown
        content?: unknown[]
        locations?: unknown[]
      }
    | {
        kind: 'tool.updated'
        toolCallId: string
        status?: AcpToolStatus
        title?: string
        input?: unknown
        output?: unknown
        content?: unknown[]
        locations?: unknown[]
      }
    | { kind: 'plan'; entries: AcpPlanEntry[] }
    | { kind: 'usage'; used: number; size: number; cost?: { amount: number; currency: string } }
    | { kind: 'mode'; modeId: string }
    | { kind: 'unknown'; update: string; body: Record<string, unknown> }
  )

export type AcpEvent =
  | AcpSessionEvent
  | {
      kind: 'permission.requested'
      sessionId: string
      toolCallId: string
      options: PermissionOption[]
      toolCall: Record<string, unknown>
    }
  | { kind: 'permission.resolved'; sessionId: string; toolCallId: string; outcome: PermissionOutcome }
  | { kind: 'turn.ended'; sessionId: string; stopReason: StopReason }
  | { kind: 'agent.exited'; code: number | null; signal: NodeJS.Signals | null }

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const list = (value: unknown): unknown[] | undefined => (Array.isArray(value) ? value : undefined)

function contentOf(value: unknown): ContentBlock | undefined {
  if (!value || typeof value !== 'object' || typeof (value as { type?: unknown }).type !== 'string') return undefined
  return value as ContentBlock
}

/** One `session/update` body → one event. Malformed known kinds degrade to
 *  `unknown` (with the raw body) rather than throwing in the stream. */
export function sessionEvent(sessionId: string, update: Record<string, unknown>, replay: boolean): AcpSessionEvent {
  const base = { sessionId, replay }
  const kind = str(update.sessionUpdate) ?? ''
  const messageId = str(update.messageId)
  const ids = messageId === undefined ? {} : { messageId }
  switch (kind) {
    case 'agent_message_chunk':
    case 'user_message_chunk': {
      const content = contentOf(update.content)
      if (!content) break
      return { ...base, kind: 'message', role: kind === 'agent_message_chunk' ? 'agent' : 'user', ...ids, content }
    }
    case 'agent_thought_chunk': {
      const content = contentOf(update.content)
      if (!content) break
      return { ...base, kind: 'thought', ...ids, content }
    }
    case 'tool_call': {
      const toolCallId = str(update.toolCallId)
      if (!toolCallId) break
      return {
        ...base,
        kind: 'tool.started',
        toolCallId,
        title: str(update.title) ?? '',
        toolKind: str(update.kind) ?? 'other',
        status: str(update.status) ?? 'pending',
        ...optional(update),
      }
    }
    case 'tool_call_update': {
      const toolCallId = str(update.toolCallId)
      if (!toolCallId) break
      const status = str(update.status)
      const title = str(update.title)
      return {
        ...base,
        kind: 'tool.updated',
        toolCallId,
        ...(status === undefined ? {} : { status }),
        ...(title === undefined ? {} : { title }),
        ...('rawOutput' in update ? { output: update.rawOutput } : {}),
        ...optional(update),
      }
    }
    case 'plan': {
      const entries = list(update.entries)
      if (!entries) break
      return {
        ...base,
        kind: 'plan',
        entries: entries.map((entry) => {
          const e = (entry ?? {}) as Record<string, unknown>
          return { content: str(e.content) ?? '', priority: str(e.priority) ?? '', status: str(e.status) ?? '' }
        }),
      }
    }
    case 'usage_update': {
      if (typeof update.used !== 'number' || typeof update.size !== 'number') break
      const cost = update.cost as { amount?: unknown; currency?: unknown } | undefined
      return {
        ...base,
        kind: 'usage',
        used: update.used,
        size: update.size,
        ...(cost && typeof cost.amount === 'number' && typeof cost.currency === 'string'
          ? { cost: { amount: cost.amount, currency: cost.currency } }
          : {}),
      }
    }
    case 'current_mode_update': {
      const modeId = str(update.currentModeId) ?? str(update.modeId)
      if (!modeId) break
      return { ...base, kind: 'mode', modeId }
    }
  }
  return { ...base, kind: 'unknown', update: kind, body: update }
}

function optional(update: Record<string, unknown>): { input?: unknown; content?: unknown[]; locations?: unknown[] } {
  const content = list(update.content)
  const locations = list(update.locations)
  return {
    ...('rawInput' in update ? { input: update.rawInput } : {}),
    ...(content ? { content } : {}),
    ...(locations ? { locations } : {}),
  }
}
