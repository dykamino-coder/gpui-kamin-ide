// Project one finished agy step. The caller owns the cursor and chains entries.
import { generatorText, pendingImage, registerGenerator, generatorReply, type ImageJobs } from './antigravity-generator'
import { hash } from 'node:crypto'
import { resultOwner, toolResults, type PendingCall } from './antigravity-results'
import { antigravityMedia } from './antigravity-media'
import { noteToolOverflow } from './antigravity-overflow'
import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { ENGINE_USAGE_SUBTYPE, type EngineUsageBlock } from '@kamin/bridge-contracts/engine-accounting'
import {
  HIDDEN_STATUSES,
  canonicalAntigravityToolUses,
  peerDelivery,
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
/** A native step; a turn note about one carries its time and model (a child whose only model step failed still names it). */
export type StepRow = Record<string, unknown>
export type { PendingCall } from './antigravity-results'
export const INTERRUPTED = 'Interrupted by user'

export interface StepContext {
  nativeId: string
  jobs?: ImageJobs
  input?: string
  modeCommands?: readonly string[]
  key: string
  index: number | null
  calls: PendingCall[]
  gaps: number[]
  parent(): string | null
  /** Writes an entry; `chain` false — bookkeeping that does not become the parent. */
  write(entry: AntigravityEntry, chain?: boolean): void
  turnNote(uuid: string, text: string, level: NoteLevel, interrupted?: boolean): void
  turnStarted(): void
  compactTrigger?(): 'manual' | 'auto'
  resolvedMedia?: ContentBlock[]
  diagnostic(reason: string): void
}

export function projectStep(row: Record<string, unknown> & { type: string; status: string }, ctx: StepContext): void {
  const { key, index, calls, write } = ctx
  const mediaBlocks = () => ctx.resolvedMedia ?? antigravityMedia(undefined, row, ctx.diagnostic)
  const id = (suffix = '') => hash('sha256', `${ctx.nativeId}:${key}${suffix}`)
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
  function writeImages(content: ContentBlock[]) {
    const uuid = id(':images')
    const model = typeof row.model === 'string' ? row.model : undefined
    write({
      ...base(uuid, 'assistant'),
      message: { id: uuid, role: 'assistant', content, ...(model ? { model } : {}) },
    })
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
      if (ctx.jobs) delete ctx.jobs.renderedFiles
      ctx.turnStarted()
      write({
        ...base(id(), 'user'),
        message: {
          role: 'user',
          content: [{ type: 'text', text: userRequest(text, ctx.modeCommands) }, ...mediaBlocks()],
        },
      })
      return
    case 'planner': {
      closeCalls()
      const blocks: ContentBlock[] = []
      if (typeof row.thinking === 'string' && row.thinking) blocks.push({ type: 'thinking', thinking: row.thinking })
      const reply = generatorText(text, ctx.jobs)
      if (reply) blocks.push({ type: 'text', text: reply })
      blocks.push(...mediaBlocks())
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
          image: pendingImage(call),
          agent: call?.name === 'invoke_subagent',
          ...(ids.length > 1 ? { also: ids.slice(1) } : {}),
        })
        uses.forEach((use, n) => blocks.push({ type: 'tool_use', id: ids[n]!, name: use.name, input: use.input }))
      })
      const model = typeof row.model === 'string' ? row.model : undefined
      if (blocks.length) {
        const uuid = id()
        write({
          ...base(uuid, 'assistant'),
          ...(typeof row.thinkingDurationMs === 'number' ? { thinkingDurationMs: row.thinkingDurationMs } : {}),
          ...(typeof row.thinkingExpanded === 'boolean' ? { thinkingExpanded: row.thinkingExpanded } : {}),
          message: { id: uuid, role: 'assistant', content: blocks, ...(model ? { model } : {}) },
        })
      }
      writeUsage()
      if (status === 'ERROR') error()
      else if (failed) ctx.turnNote(id(':note'), INTERRUPTED, 'info', true)
      return
    }
    case 'context': {
      const content =
        row.type === 'SYSTEM_MESSAGE' && ctx.jobs && ctx.input
          ? generatorReply(ctx.jobs, ctx.input, ctx.nativeId, text, ctx.diagnostic)
          : []
      if (content.length) writeImages(content)
      // The model's context, not the conversation: hidden like Claude's meta lines.
      if (text || failure) {
        const peer = peerDelivery(row.type, text)
        write({
          ...base(id(), 'user'),
          isMeta: true,
          ...(peer ? { origin: { kind: 'peer', from: peer.from } } : {}),
          message: {
            role: 'user',
            content: [{ type: 'text', text: peer?.text ?? `${row.type}: ${text || failure}` }],
          },
        })
      }
      return
    }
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
      if (ctx.jobs && owner?.image === 'generator' && row.type === 'GENERIC' && !failed && !failure)
        registerGenerator(ctx.jobs, result)
      if (owner && !failed) noteToolOverflow(ctx.nativeId, result)
      if (!callId) {
        callId = `${ctx.nativeId}:${key}`
        const name = kind ? row.type.toLowerCase() : `unsupported step ${row.type}`
        write({
          ...base(id(':call'), 'assistant'),
          message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name, input: {} }] },
        })
      }
      const media = mediaBlocks()
      const images = row.type === 'GENERATE_IMAGE' && !failed && !failure ? media.filter((b) => b.type === 'image') : []
      const rest = images.length ? media.filter((b) => b.type !== 'image') : media
      const blocks = toolResults([callId, ...(owner?.also ?? [])], result, rest, failed, owner?.agent)
      write({ ...base(id(), 'user'), message: { role: 'user', content: blocks } })
      if (images.length) writeImages(images)
    }
  }
}
