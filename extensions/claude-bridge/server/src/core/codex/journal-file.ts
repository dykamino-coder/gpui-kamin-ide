// A transcript that Bridge itself writes: codex sends an event once, so a row
// the disk refused (full, out of file handles, a volume that went away) exists
// nowhere else in Bridge. Refused rows wait and are written, in their order,
// as soon as the disk takes them.
import fs from 'node:fs'
import path from 'node:path'
import { wholeLinesEnd } from '../conversation/log-read'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.codex.journal-file')

const RETRY_MIN_MS = 250
const RETRY_MAX_MS = 10_000

export interface JournalWatch {
  /** Aborted when the chat is over: one last attempt, then nothing is written. */
  over?: AbortSignal
  /** One complete batch reached the file, including a successful delayed flush. */
  written?(): void
  /** The disk began to refuse rows. */
  refused(error: unknown): void
  /** The rows waiting at `over` that could not be written. */
  lost(rows: number): void
}

interface Waiting {
  entries: readonly object[]
  done: (written: boolean) => void
}

export class JournalFile {
  private readonly waiting: Waiting[] = []
  private timer: NodeJS.Timeout | undefined
  private delay = RETRY_MIN_MS
  private mended = false
  /** Where a write that failed half-way began, while its part is not cut off. */
  private torn: number | undefined

  constructor(
    private readonly file: string,
    private readonly watch: JournalWatch,
  ) {}

  /** Rows are waiting for the disk. */
  get behind(): boolean {
    return this.waiting.length > 0
  }

  /** A child can replay from its native thread. Never queue its events. */
  tryAppend(entries: readonly object[]): boolean {
    if (this.behind) return false
    try {
      this.write(entries)
      return true
    } catch (error) {
      this.watch.refused(error)
      return false
    }
  }

  /** The parent serializes events and waits for the disk before continuing. */
  append(entries: readonly object[]): boolean | Promise<boolean> {
    if (!this.behind) {
      if (this.tryAppend(entries)) return true
      if (this.watch.over?.aborted) {
        this.watch.lost(entries.length)
        return false
      }
      this.delay = RETRY_MIN_MS
      this.watch.over?.addEventListener('abort', this.finish, { once: true })
      this.arm()
    }
    return new Promise((done) => this.waiting.push({ entries, done }))
  }

  private arm(): void {
    this.timer = setTimeout(() => {
      if (this.flush()) return
      this.delay = Math.min(this.delay * 2, RETRY_MAX_MS)
      this.arm()
    }, this.delay)
    this.timer.unref?.()
  }

  /** Writes what waits; false while the disk still refuses it. */
  private flush(): boolean {
    while (this.waiting.length) {
      try {
        this.write(this.waiting[0]!.entries)
      } catch {
        return false
      }
      this.waiting.shift()!.done(true)
    }
    this.watch.over?.removeEventListener('abort', this.finish)
    return true
  }

  private readonly finish = (): void => {
    clearTimeout(this.timer)
    if (this.flush()) return
    const left = this.waiting.splice(0)
    this.watch.lost(left.reduce((rows, item) => rows + item.entries.length, 0))
    for (const item of left) item.done(false)
  }

  /** All of the rows or none: a full disk can take a part of them. */
  private write(entries: readonly object[]): void {
    if (this.torn !== undefined) {
      fs.truncateSync(this.file, this.torn)
      this.torn = undefined
    }
    if (!this.mended) mendTail(this.file)
    this.mended = true
    const fd = this.open()
    let size: number | undefined
    try {
      size = fs.fstatSync(fd).size
      const rows = entries.map((entry) => JSON.stringify(entry) + '\n').join('')
      const data = Buffer.from(rows)
      for (let at = 0; at < data.length;) {
        const written = fs.writeSync(fd, data, at)
        if (!written) throw new Error('Codex journal write made no progress')
        at += written
      }
    } catch (error) {
      if (size !== undefined) this.cut(size)
      throw error
    } finally {
      fs.closeSync(fd)
    }
    this.watch.written?.()
  }

  private open(): number {
    try {
      return fs.openSync(this.file, 'a', 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      return fs.openSync(this.file, 'a', 0o600)
    }
  }

  private cut(size: number): void {
    try {
      fs.truncateSync(this.file, size)
    } catch {
      this.torn = size
    }
  }
}

/** A crash can leave the last line without its end. A whole row gets it; a
 *  part of a row is no row and is cut off, so the next one does not join it. */
function mendTail(file: string): void {
  const end = wholeLinesEnd(file)
  const tail = end || fs.existsSync(file) ? readFrom(file, end) : ''
  if (!tail) return
  try {
    JSON.parse(tail)
  } catch {
    fs.truncateSync(file, end)
    return
  }
  fs.appendFileSync(file, '\n')
}

function readFrom(file: string, start: number): string {
  const fd = fs.openSync(file, 'r')
  try {
    const data = Buffer.alloc(fs.fstatSync(fd).size - start)
    let at = 0
    while (at < data.length) {
      const read = fs.readSync(fd, data, at, data.length - at, start + at)
      if (!read) break
      at += read
    }
    return data.toString('utf8', 0, at)
  } finally {
    fs.closeSync(fd)
  }
}
