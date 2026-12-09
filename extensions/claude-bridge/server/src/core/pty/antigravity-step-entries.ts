// The unified-journal entries of one finished agy trajectory step (the step
// line format and its kinds: antigravity-steps.ts). The caller keeps the
// cursor: it chains entries, writes them and shows a turn note once.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { ContentBlock, JsonlEntry, ToolResultBlock } from '../../shared/jsonl-types'
import { ENGINE_USAGE_SUBTYPE, type EngineUsageBlock } from '../../shared/engine-accounting'
import {
  HIDDEN_STATUSES,
  canonicalAntigravityToolUses,
  stepKind,
  userRequest,
  withoutStepTimes,
} from './antigravity-steps'

export type AntigravityEntry = JsonlEntry & {
  engine: 'antigravity'
  subtype?: string
  level?: 'info' | 'error'
  model?: string
  usage?: EngineUsageBlock
}
export type NoteLevel = 'info' | 'error'
/** A tool call waiting for its result: `after` — the step_index of its
 *  response, `k` — its position among that response's calls, `also` — the
 *  other cards of the same call (one per subagent), answered by its result. */
export type PendingCall = { id: string; after: number; k?: number; also?: string[] }
export const INTERRUPTED = 'Interrupted by user'

export interface StepContext {
  nativeId: string
  /** The slash commands agy puts before a request in one of its modes. */
  modeCommands?: readonly string[]
  /** The step's identity: `step:<index>`, or `offset:<n>` for a line without one. */
  key: string
  index: number | null
  /** Unanswered calls, earliest first; the step takes and adds its own. */
  calls: PendingCall[]
  /** step_index of the steps since the last response that are not tool results. */
  gaps: number[]
  parent(): string | null
  /** Writes an entry; `chain` false — bookkeeping that does not become the parent. */
  write(entry: AntigravityEntry, chain?: boolean): void
  /** A turn error or interruption, shown once per turn. */
  turnNote(uuid: string, text: string, level: NoteLevel, interrupted?: boolean): void
  /** The user's message starts a turn: its notes are not shown yet. */
  turnStarted(): void
  /** Whether a compaction was asked for in the chat (`/compact`) or is agy's own. */
  compactTrigger?(): 'manual' | 'auto'
  resolvedMedia?: ContentBlock[]
  diagnostic(reason: string): void
  /** Resolve only media belonging to this native conversation and step. */
  media?(row: Record<string, unknown>): ContentBlock[]
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** agy 1.5.21's chatconverters.mediaSummary: mime_type and uri (CLI Go
 * type metadata). Inline/file images become bytes, not a textual reference. */
export function stepMedia(row: Record<string, unknown>): ContentBlock[] {
  if (!Array.isArray(row.media)) return []
  return row.media.flatMap((media): ContentBlock[] => {
    if (!object(media) || typeof media.uri !== 'string') return []
    const uri = media.uri
    const inline = /^data:([^;,]+);base64,(.*)$/s.exec(uri)
    const mime = inline?.[1] ?? (typeof media.mime_type === 'string' ? media.mime_type : 'application/octet-stream')
    const type = mime.startsWith('image/') ? 'image' : 'attachment'
    if (inline) return [{ type, source: { type: 'base64', media_type: mime, data: inline[2]! } }]
    if (uri.startsWith('file:') || uri.startsWith('/')) {
      const file = uri.startsWith('file:') ? fileURLToPath(uri) : uri
      return [{ type, source: { type: 'base64', media_type: mime, data: fs.readFileSync(file).toString('base64') } }]
    }
    return [{ type, source: { type: 'url', url: uri } }]
  })
}

/** The pending call a tool step at `index` answers. agy gives a response's
 *  calls the steps right after it, in call order, and writes each line when
 *  its step finishes: parallel calls may finish out of order. So the result's
 *  position — its step_index after the response, less the other steps in
 *  between — names the call, not the order of the lines. -1: no call. */
function resultOwner(calls: PendingCall[], gaps: number[], index: number | null): number {
  if (index === null) return calls.length ? 0 : -1
  let best = -1
  calls.forEach((call, at) => {
    if (call.after >= index) return
    if (call.k === undefined) {
      if (best < 0) best = at
      return
    }
    const position = index - call.after - 1 - gaps.filter((gap) => gap > call.after && gap < index).length
    // The call at this position; if it was answered already, the latest call before it.
    if (call.k <= position && (best < 0 || (calls[best]!.k ?? -1) < call.k)) best = at
  })
  if (best >= 0) return best
  // A result with an earlier index than any position: the earliest call made before it.
  return calls.findIndex((call) => call.after < index)
}

export function projectStep(row: Record<string, unknown> & { type: string; status: string }, ctx: StepContext): void {
  const { key, index, calls, write } = ctx
  const id = (suffix = '') => createHash('sha256').update(`${ctx.nativeId}:${key}${suffix}`).digest('hex')
  const timestamp = typeof row.created_at === 'string' ? row.created_at : undefined
  const base = (uuid: string, type: AntigravityEntry['type']): AntigravityEntry => ({
    type,
    uuid,
    parentUuid: ctx.parent(),
    sessionId: ctx.nativeId,
    engine: 'antigravity',
    ...(timestamp ? { timestamp } : {}),
  })
  const status = row.status
  const text = typeof row.content === 'string' ? row.content : ''
  const rawFailure = typeof row.error === 'string' && row.error ? row.error : ''
  const errorCode = typeof row.error_code === 'string' && row.error_code.trim() ? row.error_code.trim() : ''
  const failure =
    rawFailure && errorCode && !rawFailure.includes(errorCode)
      ? `${rawFailure} (${errorCode})`
      : rawFailure || errorCode
  const failed = status === 'ERROR' || status === 'CANCELED' || status === 'INTERRUPTED'
  const error = () => ctx.turnNote(id(':note'), failure || text || 'Antigravity reported an error', 'error')
  // An unanswered call before the next response or user message never gets a result.
  const closeCall = (call: PendingCall) =>
    write({
      ...base(id(`:closed:${call.id}`), 'user'),
      message: {
        role: 'user',
        content: [call.id, ...(call.also ?? [])].map((tool_use_id) => ({
          type: 'tool_result' as const,
          tool_use_id,
          content: 'No result recorded',
        })),
      },
    })
  const closeCalls = () => {
    ctx.gaps.splice(0)
    for (const call of calls.splice(0)) closeCall(call)
  }
  const kind = stepKind(row.type)
  const writeUsage = () => {
    const tokens = (name: string) => (Number.isSafeInteger(row[name]) && Number(row[name]) > 0 ? Number(row[name]) : 0)
    const usage = {
      input_tokens: tokens('input_tokens'),
      cache_read_input_tokens: tokens('cache_read_tokens'),
      output_tokens: tokens('output_tokens'),
    }
    const model = typeof row.model === 'string' ? row.model : undefined
    // Native response and CHECKPOINT usage; bookkeeping never becomes a parent.
    if (usage.input_tokens + usage.cache_read_input_tokens + usage.output_tokens > 0)
      write(
        {
          ...base(id(':usage'), 'system'),
          subtype: ENGINE_USAGE_SUBTYPE,
          usageKind: kind === 'compact' ? 'service' : 'response',
          ...(model ? { model } : {}),
          usage,
        },
        false,
      )
  }
  // A cleared or invalid step is not shown, but it holds its step_index, so a
  // later result's position counts it by its kind: any other step is a gap; a
  // tool step is its call's result, and that call is answered with nothing.
  if (HIDDEN_STATUSES.has(status)) {
    if (index === null) return
    if (kind && kind !== 'tool') {
      if (!ctx.gaps.includes(index)) ctx.gaps.push(index)
      return
    }
    const at = resultOwner(calls, ctx.gaps, index)
    if (at >= 0) closeCall(calls.splice(at, 1)[0]!)
    return
  }
  if (!kind) ctx.diagnostic(`unknown step type ${row.type.slice(0, 60)}`)
  if (index !== null && kind && kind !== 'tool' && kind !== 'user' && kind !== 'planner') ctx.gaps.push(index)
  switch (kind ?? 'tool') {
    case 'silent':
      return
    case 'user':
      closeCalls()
      ctx.turnStarted()
      write({
        ...base(id(), 'user'),
        message: {
          role: 'user',
          content: [
            { type: 'text', text: userRequest(text, ctx.modeCommands) },
            ...(ctx.resolvedMedia ?? ctx.media?.(row) ?? stepMedia(row)),
          ],
        },
      })
      return
    case 'planner': {
      closeCalls()
      const blocks: ContentBlock[] = []
      if (typeof row.thinking === 'string' && row.thinking) blocks.push({ type: 'thinking', thinking: row.thinking })
      if (text) blocks.push({ type: 'text', text })
      blocks.push(...(ctx.resolvedMedia ?? ctx.media?.(row) ?? stepMedia(row)))
      const toolCalls = Array.isArray(row.tool_calls) ? row.tool_calls : []
      toolCalls.forEach((call, k) => {
        const uses = canonicalAntigravityToolUses(call)
        if (!uses.length) return
        const callId = `${ctx.nativeId}:${key}:${k}`
        const ids = uses.map((_, n) => (n ? `${callId}:${n}` : callId))
        calls.push({
          id: callId,
          after: index ?? -1,
          k: calls.length,
          ...(ids.length > 1 ? { also: ids.slice(1) } : {}),
        })
        uses.forEach((use, n) => blocks.push({ type: 'tool_use', id: ids[n]!, name: use.name, input: use.input }))
      })
      const model = typeof row.model === 'string' ? row.model : undefined
      if (blocks.length)
        write({
          ...base(id(), 'assistant'),
          ...(typeof row.thinkingDurationMs === 'number' ? { thinkingDurationMs: row.thinkingDurationMs } : {}),
          ...(typeof row.thinkingExpanded === 'boolean' ? { thinkingExpanded: row.thinkingExpanded } : {}),
          message: { id: id(), role: 'assistant', content: blocks, ...(model ? { model } : {}) },
        })
      writeUsage()
      if (status === 'ERROR') error()
      else if (failed) ctx.turnNote(id(':note'), INTERRUPTED, 'info', true)
      return
    }
    case 'context':
      // The model's context, not the conversation: hidden like Claude's meta lines.
      if (text || failure)
        write({
          ...base(id(), 'user'),
          isMeta: true,
          message: { role: 'user', content: [{ type: 'text', text: `${row.type}: ${text || failure}` }] },
        })
      return
    case 'error':
      error()
      return
    case 'compact':
      writeUsage()
      write({
        ...base(id(), 'system'),
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        level: 'info',
        compactMetadata: { trigger: ctx.compactTrigger?.() ?? 'auto' },
      })
      // The summary agy continues from, shown collapsed like Claude's.
      if (text)
        write({
          ...base(id(':summary'), 'user'),
          isCompactSummary: true,
          isMeta: true,
          message: { role: 'user', content: [{ type: 'text', text }] },
        })
      return
    case 'tool': {
      const exit = Number.isSafeInteger(row.exit_code) ? `\nExit code: ${String(row.exit_code)}` : ''
      const result =
        [withoutStepTimes(text), failure].filter(Boolean).join('\n') + exit || (failed ? status.toLowerCase() : '')
      const at = resultOwner(calls, ctx.gaps, index)
      const owner = at >= 0 ? calls.splice(at, 1)[0] : undefined
      let callId = owner?.id
      // A step without a call (injected by a hook or the CLI, or of an unknown
      // type) shows as its own tool card named after the step.
      if (!callId) {
        callId = `${ctx.nativeId}:${key}`
        const name = kind ? row.type.toLowerCase() : `unsupported step ${row.type}`
        write({
          ...base(id(':call'), 'assistant'),
          message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name, input: {} }] },
        })
      }
      const media = ctx.resolvedMedia ?? ctx.media?.(row) ?? stepMedia(row)
      // One result answers every card of its call (each subagent of one launch).
      const blocks = [callId, ...(owner?.also ?? [])].map((tool_use_id) => {
        const block: ToolResultBlock & { is_error?: boolean } = {
          type: 'tool_result',
          tool_use_id,
          content: media.length ? [{ type: 'text', text: result }, ...media] : result,
        }
        if (failed) block.is_error = true
        return block
      })
      write({ ...base(id(), 'user'), message: { role: 'user', content: blocks } })
    }
  }
}
