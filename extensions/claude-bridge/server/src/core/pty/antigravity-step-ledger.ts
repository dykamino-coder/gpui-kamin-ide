// The projected steps of one Antigravity conversation: step_index → digest of
// its line and the chat entry it continues from. The ledger lives in
// `${projection}.steps`, one record per line in projection order
// ("<step_index> <digest> [<parent>|-]"); memory holds only a window of the
// newest records and a sparse page index, so a long history is read in pages
// instead of whole. Records reach the file only through flush(), which the
// projection calls after its cursor: the file never runs ahead of the cursor.
import fs from 'node:fs'

export type StepRecord = {
  digest: string
  /** The chat's last entry before the step; null: the root; undefined: a
   *  projection written before parents were recorded. */
  parent?: string | null
}

/** Newest records kept in memory: repeated and recent lines resolve without I/O. */
const WINDOW = 1024
/** One page start remembered per this many records on disk. */
const PAGE = 256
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
function* lines(file: string, from = 0): Generator<[string, number]> {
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
    for (let position = from; ;) {
      const n = fs.readSync(fd, buffer, 0, CHUNK, position)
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
  /** Newest records already on disk, in insertion order. */
  private window = new Map<number, StepRecord>()
  /** Records set since the last flush, not yet on disk. */
  private pending = new Map<number, StepRecord>()
  /** [step_index, byte offset] of every PAGE-th record on disk. */
  private pages: [number, number][] = []
  private onDisk = 0
  /** End of the last record read or written. */
  private end = 0
  /** Records on disk are in rising step_index order: page lookups are valid. */
  private sorted = true
  private lastIndex = -1
  /** The page of disk records read last. */
  private page: { number: number; records: Map<number, StepRecord> } | null = null
  /** Disk records with step_index at or above this were dropped by a rewind. */
  private cutoff = Infinity
  /** The file is rewritten at the next flush (a rewind, or a new ledger). */
  private rewrite = false

  private constructor(public file: string) {}

  /** The ledger in `file`, read once in chunks: only its window and pages stay. */
  static load(file: string): StepLedger {
    const ledger = new StepLedger(file)
    for (const [text, offset] of lines(file)) ledger.adopt(text, offset)
    return ledger
  }

  /** A ledger that ignores what `file` holds now and replaces it at the next flush. */
  static fresh(file: string): StepLedger {
    const ledger = new StepLedger(file)
    ledger.rewrite = true
    return ledger
  }

  /** Records kept in memory. */
  get resident(): number {
    return this.window.size + this.pending.size + (this.page?.records.size ?? 0)
  }

  private adopt(text: string, offset: number): void {
    const parsed = parse(text)
    this.end = offset + Buffer.byteLength(text) + 1
    if (!parsed) return
    const [index, record] = parsed
    this.page = null
    if (this.onDisk % PAGE === 0) this.pages.push([index, offset])
    this.onDisk++
    if (index <= this.lastIndex) this.sorted = false
    this.lastIndex = Math.max(this.lastIndex, index)
    this.window.delete(index)
    this.window.set(index, record)
    if (this.window.size > WINDOW) this.window.delete(this.window.keys().next().value!)
  }

  get(index: number): StepRecord | undefined {
    const pending = this.pending.get(index)
    if (pending) return pending
    if (index >= this.cutoff) return
    const recent = this.window.get(index)
    if (recent) return recent
    if (index > this.lastIndex || !this.onDisk) return
    return this.scan(index)
  }

  has(index: number): boolean {
    return this.get(index) !== undefined
  }

  /** Read the record from its page on disk (all of it when out of order: last wins). */
  private scan(index: number): StepRecord | undefined {
    let from = 0
    if (this.sorted) {
      let page = -1
      let low = 0
      let high = this.pages.length - 1
      while (low <= high) {
        const middle = (low + high) >> 1
        if (this.pages[middle]![0] <= index) {
          page = middle
          low = middle + 1
        } else high = middle - 1
      }
      if (page === -1) return
      // A rewritten file is compared step after step: one page is read once.
      if (this.page?.number !== page) {
        const records = new Map<number, StepRecord>()
        const until = this.pages[page + 1]?.[1] ?? this.end
        for (const [text, offset] of lines(this.file, this.pages[page]![1])) {
          if (offset >= until) break
          const parsed = parse(text)
          if (parsed) records.set(parsed[0], parsed[1])
        }
        this.page = { number: page, records }
      }
      return this.page.records.get(index)
    }
    let found: StepRecord | undefined
    for (const [text, offset] of lines(this.file, from)) {
      if (offset >= this.end) break
      const parsed = parse(text)
      if (!parsed) continue
      if (parsed[0] === index) {
        found = parsed[1]
        if (this.sorted) break
      } else if (this.sorted && parsed[0] > index) break
    }
    return found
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

  /** Write what was set since the last flush; a rewound or new ledger is
   *  rewritten whole, page by page. */
  flush(): void {
    if (!this.rewrite) {
      if (!this.pending.size) return
      const encoded = [...this.pending].map(([index, record]) => stepRecordLine(index, record)).join('')
      const at = this.size()
      fs.appendFileSync(this.file, encoded, { mode: 0o600 })
      let offset = at
      for (const [index, record] of this.pending) {
        const text = stepRecordLine(index, record)
        this.adopt(text.slice(0, -1), offset)
        offset += Buffer.byteLength(text)
      }
      this.pending.clear()
      return
    }
    const next = `${this.file}.next`
    const fd = fs.openSync(next, 'w', 0o600)
    try {
      let batch = ''
      const write = (text: string) => {
        batch += text
        if (batch.length >= CHUNK) {
          fs.writeSync(fd, batch)
          batch = ''
        }
      }
      if (this.onDisk)
        for (const [text, offset] of lines(this.file)) {
          if (offset >= this.end) break
          const parsed = parse(text)
          if (parsed && parsed[0] < this.cutoff && !this.pending.has(parsed[0])) write(`${text}\n`)
        }
      for (const [index, record] of this.pending) write(stepRecordLine(index, record))
      if (batch) fs.writeSync(fd, batch)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(next, this.file)
    this.reload()
  }

  /** Read the rewritten file again: its window and pages only. */
  private reload(): void {
    this.window = new Map()
    this.pending = new Map()
    this.pages = []
    this.onDisk = 0
    this.end = 0
    this.sorted = true
    this.lastIndex = -1
    this.cutoff = Infinity
    this.rewrite = false
    this.page = null
    for (const [text, offset] of lines(this.file)) this.adopt(text, offset)
  }

  private size(): number {
    try {
      return fs.statSync(this.file).size
    } catch {
      return 0
    }
  }

  /** Every record, page by page, in file order (pending ones last). */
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
