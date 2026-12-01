// Схема transcript.jsonl Google не опубликована. Это проверяемый договор fixture,
// а не утверждение о реальном CLI; неизвестные записи сохраняются в диагностике.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'

const MAX_LINE = 1024 * 1024
export type AntigravityEntry = JsonlEntry & { engine: 'antigravity' }
type Cursor = { input: number; output: number; parent: string | null }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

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
        !(saved.parent === null || typeof saved.parent === 'string')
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
    if (!object(row)) {
      this.diagnostic('non-object record')
      return
    }
    // Обрабатываем только полностью записанные сообщения известного договора.
    // Частичные/новые виды не угадываем, пользователь видит настоящую консоль.
    const blocks: ContentBlock[] = []
    let type: 'user' | 'assistant'
    if ((row.type === 'user' || row.type === 'assistant') && typeof row.content === 'string') {
      type = row.type
      blocks.push({ type: 'text', text: row.content })
    } else if (
      row.type === 'tool_use' &&
      typeof row.id === 'string' &&
      typeof row.name === 'string' &&
      object(row.args)
    ) {
      type = 'assistant'
      blocks.push({ type: 'tool_use', id: row.id, name: row.name, input: row.args })
    } else if (row.type === 'tool_result' && typeof row.id === 'string' && typeof row.content === 'string') {
      type = 'user'
      blocks.push({ type: 'tool_result', tool_use_id: row.id, content: row.content })
    } else {
      this.diagnostic('unsupported record shape')
      return
    }
    const uuid = createHash('sha256').update(`${this.nativeId}:${offset}`).digest('hex')
    const entry: AntigravityEntry = {
      type,
      uuid,
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      ...(typeof row.timestamp === 'string' ? { timestamp: row.timestamp } : {}),
      message: { role: type, content: blocks, ...(typeof row.model === 'string' ? { model: row.model } : {}) },
    }
    const encoded = `${JSON.stringify(entry)}\n`
    emit(encoded)
    this.cursor.output += Buffer.byteLength(encoded)
    this.cursor.parent = uuid
  }
}
