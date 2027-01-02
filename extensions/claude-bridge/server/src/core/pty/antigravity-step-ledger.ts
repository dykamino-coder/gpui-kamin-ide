//! Индекс шагов на диске. В памяти остаются окно последних шагов и границы страниц.
//! Только flush() фиксирует изменения вместе с курсором проекции.
import { fileSize } from '../utils/file-state'
import fs from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { LedgerPages } from './antigravity-ledger-pages'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

export type StepRecord = {
  digest: string
  /** Родитель до шага. null у корня, undefined в старом формате. */
  parent?: string | null
}

/** Newest records kept in memory: repeated and recent lines resolve without I/O. */
const WINDOW = 1024
const CHUNK = 65536

function parse(line: string): [number, StepRecord] | null {
  const [index, digest, parent] = line.split(' ')
  if (!index || !digest) return null
  const step = Number(index)
  if (!Number.isSafeInteger(step)) return null
  return [step, parent ? { digest, parent: parent === '-' ? null : parent } : { digest }]
}

export function stepRecordLine(index: number, record: StepRecord): string {
  return record.parent === undefined
    ? `${index} ${record.digest}\n`
    : `${index} ${record.digest} ${record.parent ?? '-'}\n`
}

/** Each complete line of `file` from byte `from`, with its start offset, read in chunks. */
function* lines(file: string, from = 0, until = Infinity): Generator<[string, number]> {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  try {
    const buffer = Buffer.allocUnsafe(CHUNK)
    let carry = Buffer.alloc(0)
    let carryAt = from
    for (let position = from; position < until;) {
      const n = fs.readSync(fd, buffer, 0, Math.min(CHUNK, until - position), position)
      if (!n) break
      position += n
      const data = carry.length ? Buffer.concat([carry, buffer.subarray(0, n)]) : buffer.subarray(0, n)
      let start = 0
      for (let i = data.indexOf(10); i !== -1; i = data.indexOf(10, start)) {
        yield [data.subarray(start, i).toString('utf8'), carryAt + start]
        start = i + 1
      }
      carryAt += start
      carry = Buffer.from(data.subarray(start))
    }
  } finally {
    fs.closeSync(fd)
  }
}

export class StepLedger {
  private window = new Map<number, StepRecord>()
  private pending = new Map<number, StepRecord>()
  private pages = new LedgerPages()
  private onDisk = 0
  private end = 0
  private lastIndex = -1
  /** Disk records with step_index at or above this were dropped by a rewind. */
  private cutoff = Infinity
  /** The file is rewritten at the next flush (a rewind, or a new ledger). */
  private rewrite = false

  private constructor(public file: string) {}

  /** The ledger in `file`, read once in chunks: only its window and pages stay. */
  static load(file: string, deferLarge = false): StepLedger {
    const ledger = new StepLedger(file)
    if (deferLarge && fileSize(file) > 512 * 1024) ledger.deferred = true
    else for (const [text, offset] of lines(file)) ledger.adopt(text, offset)
    return ledger
  }

  deferred = false

  async prepare() {
    if (!this.deferred) return
    let deadline = performance.now() + 4
    for (const [text, offset] of lines(this.file)) {
      this.adopt(text, offset)
      if (performance.now() >= deadline) {
        await setImmediate()
        deadline = performance.now() + 4
      }
    }
    this.deferred = false
  }

  /** A ledger that ignores what `file` holds now and replaces it at the next flush. */
  static fresh(file: string): StepLedger {
    const ledger = new StepLedger(file)
    ledger.rewrite = true
    return ledger
  }

  get resident(): number {
    return this.window.size + this.pending.size + this.pages.resident
  }

  private adopt(text: string, offset: number): void {
    const parsed = parse(text)
    if (parsed) this.index(parsed[0], parsed[1], offset, Buffer.byteLength(text) + 1)
  }

  private index(index: number, record: StepRecord, offset: number, length: number): void {
    this.end = offset + length
    this.pages.add(index, offset, this.end)
    this.onDisk++
    this.lastIndex = Math.max(this.lastIndex, index)
    keepLatest(this.window, index, record, WINDOW)
  }

  get(index: number): StepRecord | undefined {
    const pending = this.pending.get(index)
    if (pending) return pending
    if (index >= this.cutoff) return
    const recent = this.window.get(index)
    if (recent) return recent
    if (index > this.lastIndex || !this.onDisk) return
    return this.pages.get(index, (from, until) => {
      const records = new Map<number, StepRecord>()
      for (const [text] of lines(this.file, from, until)) {
        const parsed = parse(text)
        if (parsed) records.set(parsed[0], parsed[1])
      }
      return records
    })
  }

  has(index: number): boolean {
    return this.get(index) !== undefined
  }

  set(index: number, record: StepRecord): void {
    this.pending.delete(index)
    this.pending.set(index, record)
  }

  /** A rewind to `index`: it and the later steps belong to the branch left behind. */
  dropFrom(index: number): void {
    for (const step of [...this.pending.keys()]) if (step >= index) this.pending.delete(step)
    for (const step of [...this.window.keys()]) if (step >= index) this.window.delete(step)
    this.cutoff = Math.min(this.cutoff, index)
    this.rewrite = true
  }

  private appended(encoded: string[], offset: number) {
    let i = 0
    for (const [index, record] of this.pending) {
      const length = Buffer.byteLength(encoded[i++]!)
      this.index(index, record, offset, length)
      offset += length
    }
    this.pending.clear()
  }

  // У временной проекции один писатель, а конец индекса известен без stat.
  async flushReplay() {
    if (this.rewrite) {
      this.flush()
      return
    }
    if (!this.pending.size) return
    const encoded = this.encoded()
    await fs.promises.appendFile(this.file, encoded.join(''), { mode: 0o600 })
    this.appended(encoded, this.end)
  }

  private encoded() {
    return Array.from(this.pending, ([index, record]) => stepRecordLine(index, record))
  }

  /** Возвращает true, если прежний индекс перенесён в резерв. */
  flush(backup?: string): boolean {
    if (!this.rewrite) {
      if (!this.pending.size) return false
      const encoded = this.encoded()
      const offset = fileSize(this.file)
      fs.appendFileSync(this.file, encoded.join(''), { mode: 0o600 })
      this.appended(encoded, offset)
      return false
    }
    const next = `${this.file}.next`
    const replacement = new StepLedger(this.file)
    const fd = fs.openSync(next, 'w', 0o600)
    try {
      let batch = ''
      const write = (index: number, record: StepRecord, text = stepRecordLine(index, record)) => {
        replacement.index(index, record, replacement.end, Buffer.byteLength(text))
        batch += text
        if (batch.length >= CHUNK) {
          fs.writeFileSync(fd, batch)
          batch = ''
        }
      }
      if (this.onDisk)
        for (const [text, offset] of lines(this.file)) {
          if (offset >= this.end) break
          const parsed = parse(text)
          if (parsed && parsed[0] < this.cutoff && !this.pending.has(parsed[0]))
            write(parsed[0], parsed[1], `${text}\n`)
        }
      for (const [index, record] of this.pending) write(index, record)
      if (batch) fs.writeFileSync(fd, batch)
    } finally {
      fs.closeSync(fd)
    }
    if (backup) fs.renameSync(this.file, backup)
    fs.renameSync(next, this.file)
    // Publish the new index only after the atomic rename succeeds.
    this.window = replacement.window
    this.pages = replacement.pages
    this.onDisk = replacement.onDisk
    this.end = replacement.end
    this.lastIndex = replacement.lastIndex
    this.pending.clear()
    this.cutoff = Infinity
    this.rewrite = false
    return !!backup
  }

  *records(): Generator<[number, StepRecord]> {
    if (this.onDisk)
      for (const [text, offset] of lines(this.file)) {
        if (offset >= this.end) break
        const parsed = parse(text)
        if (parsed && parsed[0] < this.cutoff && !this.pending.has(parsed[0])) yield parsed
      }
    yield* this.pending
  }

  /** Move the ledger's file (the records stay where they are on disk). */
  moveTo(file: string): void {
    fs.renameSync(this.file, file)
    this.file = file
  }
}
