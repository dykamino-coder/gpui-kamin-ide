// Проекция transcript.jsonl agy (одна строка — один шаг траектории, схема в
// antigravity-steps.ts) в единый журнал. Шаг неизвестного типа или статуса виден
// в чате записью «Unsupported Antigravity step»; битые строки — в диагностике.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { ContentBlock, JsonlEntry, ToolResultBlock } from '../../shared/jsonl-types'
import { ENGINE_USAGE_SUBTYPE, type EngineUsageBlock } from '../../shared/engine-accounting'
import { FINISHED_STATUSES, HIDDEN_STATUSES, UNFINISHED_STATUSES, stepKind } from './antigravity-steps'

const MAX_LINE = 1024 * 1024
export type AntigravityEntry = JsonlEntry & {
  engine: 'antigravity'
  subtype?: string
  level?: 'info' | 'error'
  model?: string
  usage?: EngineUsageBlock
}
/** calls — tool calls still waiting for their result step; turnError — the turn
 *  already shows an error (from a step or the Stop hook), so it is shown once. */
type Cursor = { input: number; output: number; parent: string | null; calls?: string[]; turnError?: boolean }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The user's own text: agy wraps it in <USER_REQUEST> next to the local time
 *  and setting changes it adds for the model (live agy 1.5.20). */
function userRequest(content: string): string {
  const match = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)
  return match?.[1] ?? content
}

/** Tool call arguments: agy writes each value JSON-encoded ("\"ls\"", "5000",
 *  "true"); a value that is not valid JSON stays as written. */
function toolArgs(args: unknown): Record<string, unknown> {
  if (!object(args)) return {}
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => {
      if (typeof value !== 'string') return [key, value]
      try {
        return [key, JSON.parse(value) as unknown]
      } catch {
        return [key, value]
      }
    }),
  )
}

/** A tool result's leading "Created At:" / "Completed At:" lines (GENERIC steps). */
function withoutStepTimes(content: string): string {
  return content.replace(/^(?:(?:Created|Completed) At: [^\n]*\n)+/, '')
}

export class AntigravityTranscript {
  private cursor: Cursor = { input: 0, output: 0, parent: null }
  private position = 0
  private pending = Buffer.alloc(0)
  private oversized = false
  /** Реально прочитанные байты: тест проверяет отсутствие повторного чтения. */
  bytesRead = 0

  constructor(
    readonly input: string,
    readonly output: string,
    private readonly nativeId: string,
    private readonly diagnostic: (reason: string) => void,
  ) {
    fs.mkdirSync(path.dirname(output), { recursive: true })
    try {
      const saved: unknown = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
      if (
        !object(saved) ||
        !Number.isSafeInteger(saved.input) ||
        !Number.isSafeInteger(saved.output) ||
        Number(saved.input) < 0 ||
        Number(saved.output) < 0 ||
        !(saved.parent === null || typeof saved.parent === 'string') ||
        !(
          saved.calls === undefined ||
          (Array.isArray(saved.calls) && saved.calls.every((c) => typeof c === 'string'))
        ) ||
        !(saved.turnError === undefined || typeof saved.turnError === 'boolean')
      )
        throw new Error('Invalid cursor')
      if (fs.statSync(output).size < Number(saved.output)) throw new Error('Projection is truncated')
      this.cursor = saved as Cursor
      fs.truncateSync(output, this.cursor.output)
    } catch (error) {
      if (fs.existsSync(`${output}.cursor`) || fs.existsSync(output)) throw error
      fs.writeFileSync(output, '', { mode: 0o600 })
    }
    this.position = this.cursor.input
  }

  /** Один проход ограничен 4 МиБ; незавершённая строка — 1 МиБ. */
  drain(): void {
    if (!fs.existsSync(this.input)) return
    const fd = fs.openSync(this.input, 'r')
    let output: number | undefined
    try {
      const size = fs.fstatSync(fd).size
      if (size < this.position) throw new Error('Native transcript was truncated')
      if (size === this.position) return
      output = fs.openSync(this.output, 'a')
      let chunks: string[] = []
      let chunkBytes = 0
      const flush = () => {
        if (!chunkBytes) return
        fs.writeFileSync(output!, chunks.join(''))
        chunks = []
        chunkBytes = 0
      }
      const emit = (encoded: string) => {
        chunks.push(encoded)
        chunkBytes += Buffer.byteLength(encoded)
        if (chunkBytes >= 65536) flush()
      }
      const buffer = Buffer.allocUnsafe(65536)
      for (let budget = 4 * 1024 * 1024; budget > 0;) {
        const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, budget), this.position)
        if (!n) break
        budget -= n
        this.bytesRead += n
        let start = 0
        for (let i = 0; i < n; i++) {
          if (buffer[i] !== 10) continue
          const part = buffer.subarray(start, i)
          if (!this.oversized && this.pending.length + part.length <= MAX_LINE) {
            const line = Buffer.concat([this.pending, part]).toString('utf8').trim()
            if (line) this.consume(line, this.position + i + 1, emit)
          } else this.diagnostic('oversized record')
          this.pending = Buffer.alloc(0)
          this.oversized = false
          this.cursor.input = this.position + i + 1
          start = i + 1
        }
        const rest = buffer.subarray(start, n)
        if (!this.oversized && this.pending.length + rest.length <= MAX_LINE) {
          this.pending = Buffer.concat([this.pending, rest])
        } else {
          this.pending = Buffer.alloc(0)
          this.oversized = true
        }
        this.position += n
      }
      flush()
      this.saveCursor()
    } finally {
      if (output !== undefined) fs.closeSync(output)
      fs.closeSync(fd)
    }
  }

  /** A Bridge note about the turn (its error or interruption), the system
   *  entry shape every engine's chat renders; placed after what the CLI wrote.
   *  Keyed by the native byte offset: a repeated hook adds no second note. */
  note(kind: string, level: 'info' | 'error', text: string, interruptedByUser = false): void {
    this.drain()
    const uuid = createHash('sha256').update(`${this.nativeId}:note:${kind}:${this.cursor.input}`).digest('hex')
    if (this.cursor.parent === uuid) return
    // The CLI may already have written the turn's error as a step.
    if (level === 'error' && this.cursor.turnError) return
    if (level === 'error') this.cursor.turnError = true
    const entry: AntigravityEntry & { level: 'info' | 'error' } = {
      type: 'system',
      uuid,
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      timestamp: new Date().toISOString(),
      content: text,
      level,
      ...(interruptedByUser ? { interruptedByUser } : {}),
    }
    const encoded = `${JSON.stringify(entry)}\n`
    fs.appendFileSync(this.output, encoded)
    this.cursor.output += Buffer.byteLength(encoded)
    this.cursor.parent = uuid
    this.saveCursor()
  }

  private saveCursor(): void {
    fs.writeFileSync(`${this.output}.cursor.tmp`, JSON.stringify(this.cursor), { mode: 0o600 })
    fs.renameSync(`${this.output}.cursor.tmp`, `${this.output}.cursor`)
  }

  private consume(line: string, offset: number, emit: (encoded: string) => void): void {
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      this.diagnostic('invalid JSON')
      return
    }
    if (!object(row) || typeof row.type !== 'string' || typeof row.status !== 'string') {
      this.diagnostic('non-step record')
      return
    }
    const id = (suffix: string) => createHash('sha256').update(`${this.nativeId}:${offset}${suffix}`).digest('hex')
    const base = (uuid: string, type: AntigravityEntry['type']): AntigravityEntry => ({
      type,
      uuid,
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      ...(typeof row.created_at === 'string' ? { timestamp: row.created_at } : {}),
    })
    const write = (entry: AntigravityEntry, chain = true) => {
      const encoded = `${JSON.stringify(entry)}\n`
      emit(encoded)
      this.cursor.output += Buffer.byteLength(encoded)
      if (chain) this.cursor.parent = entry.uuid
    }
    const note = (text: string, level: 'info' | 'error', suffix = '') =>
      write({ ...base(id(suffix), 'system'), content: text, level })
    const status = row.status
    if (UNFINISHED_STATUSES.has(status) || HIDDEN_STATUSES.has(status)) return
    const kind = stepKind(row.type)
    if (!kind || !FINISHED_STATUSES.has(status)) {
      note(`Unsupported Antigravity step: ${row.type} (${status})`, 'info')
      return
    }
    const text = typeof row.content === 'string' ? row.content : ''
    const failure = typeof row.error === 'string' && row.error ? row.error : ''
    const failed = status === 'ERROR' || status === 'CANCELED' || status === 'INTERRUPTED'
    const calls = (this.cursor.calls ??= [])
    // An unanswered call before the next response or user message never gets a result.
    const closeCalls = () => {
      for (const callId of calls.splice(0))
        write({
          ...base(id(`:closed:${callId}`), 'user'),
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: callId, content: 'No result recorded' }],
          },
        })
    }
    switch (kind) {
      case 'silent':
        return
      case 'user':
        closeCalls()
        this.cursor.turnError = false
        write({
          ...base(id(''), 'user'),
          message: { role: 'user', content: [{ type: 'text', text: userRequest(text) }] },
        })
        return
      case 'planner': {
        closeCalls()
        const blocks: ContentBlock[] = []
        if (typeof row.thinking === 'string' && row.thinking) blocks.push({ type: 'thinking', thinking: row.thinking })
        if (text) blocks.push({ type: 'text', text })
        const toolCalls = Array.isArray(row.tool_calls) ? row.tool_calls : []
        toolCalls.forEach((call, k) => {
          if (!object(call) || typeof call.name !== 'string') return
          const callId = `${this.nativeId}:${offset}:${k}`
          calls.push(callId)
          blocks.push({ type: 'tool_use', id: callId, name: call.name, input: toolArgs(call.args) })
        })
        const model = typeof row.model === 'string' ? row.model : undefined
        if (blocks.length)
          write({
            ...base(id(''), 'assistant'),
            message: { role: 'assistant', content: blocks, ...(model ? { model } : {}) },
          })
        const tokens = (key: string) => (Number.isSafeInteger(row[key]) && Number(row[key]) > 0 ? Number(row[key]) : 0)
        const usage = {
          input_tokens: tokens('input_tokens'),
          cache_read_input_tokens: tokens('cache_read_tokens'),
          output_tokens: tokens('output_tokens'),
        }
        // Bookkeeping, not conversation: like codex, it does not become the parent.
        if (usage.input_tokens + usage.cache_read_input_tokens + usage.output_tokens > 0)
          write(
            { ...base(id(':usage'), 'system'), subtype: ENGINE_USAGE_SUBTYPE, ...(model ? { model } : {}), usage },
            false,
          )
        if (failed) this.turnFailure(failure || text, status, note)
        return
      }
      case 'context':
        note(text || failure, 'info')
        return
      case 'error':
        this.cursor.turnError = true
        note(failure || text || 'Antigravity reported an error', 'error')
        return
      case 'compact':
        write({
          ...base(id(''), 'system'),
          subtype: 'compact_boundary',
          content: 'Conversation compacted',
          level: 'info',
          compactMetadata: { trigger: 'auto' },
        })
        return
      case 'tool': {
        const exit = Number.isSafeInteger(row.exit_code) ? `\nExit code: ${String(row.exit_code)}` : ''
        const result =
          [withoutStepTimes(text), failure].filter(Boolean).join('\n') + exit || (failed ? status.toLowerCase() : '')
        let callId = calls.shift()
        // A step without a call (injected by a hook or the CLI) shows as its own tool card.
        if (!callId) {
          callId = `${this.nativeId}:${offset}`
          write({
            ...base(id(':call'), 'assistant'),
            message: {
              role: 'assistant',
              content: [{ type: 'tool_use', id: callId, name: row.type.toLowerCase(), input: {} }],
            },
          })
        }
        const block: ToolResultBlock & { is_error?: boolean } = {
          type: 'tool_result',
          tool_use_id: callId,
          content: result,
        }
        if (failed) block.is_error = true
        write({ ...base(id(''), 'user'), message: { role: 'user', content: [block] } })
      }
    }
  }

  /** A response that ended in error or was canceled, once per turn. */
  private turnFailure(
    text: string,
    status: string,
    note: (text: string, level: 'info' | 'error', suffix?: string) => void,
  ) {
    if (status === 'ERROR') {
      if (this.cursor.turnError) return
      this.cursor.turnError = true
      note(text || 'Antigravity reported an error', 'error', ':failed')
    } else note('Interrupted', 'info', ':failed')
  }
}
