// Bounded diagnostic queue. Only one append or rotation owns the path. Each
// append closes its descriptor before the next rename (Windows sharing).
import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises"
import { dirname } from "node:path"

export interface RollingLogOptions {
  maxBytes: number
  backups: number
  rotateOnOpen?: boolean
}

const QUEUE_BYTES = 8 * 1024 * 1024
const QUEUE_ITEMS = 16384
const BATCH_BYTES = 64 * 1024

export async function rotateLogFiles(path: string, backups: number): Promise<boolean> {
  try {
    if (!backups) await rm(path, { force: true })
    else {
      for (let i = backups; i > 0; i--) {
        const from = i === 1 ? path : `${path}.${String(i - 1)}`
        try { await rename(from, `${path}.${String(i)}`) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
      }
    }
    return true
  } catch { return false }
}

interface Entry { data: Buffer; record: boolean }

export class RollingLogWriter {
  private closed = false
  private bytes = 0
  private queued = 0
  private queue: Entry[] = []
  private running: Promise<void> | undefined
  private failed = false
  private initialized = false

  constructor(readonly path: string, private readonly options: RollingLogOptions) {
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) {
      throw new Error("rolling log maxBytes must be a positive safe integer")
    }
    if (!Number.isSafeInteger(options.backups) || options.backups < 0) {
      throw new Error("rolling log backups must be a non-negative safe integer")
    }
    this.start()
  }

  private async initialize(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    try { this.bytes = (await stat(this.path)).size }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
    if (this.bytes && this.options.rotateOnOpen) await this.rotate()
    this.initialized = true
  }

  private async rotate(): Promise<void> {
    if (!await rotateLogFiles(this.path, this.options.backups)) throw new Error("Log rotation failed")
    this.bytes = 0
  }

  /** Admission, not a durability acknowledgement. Drop diagnostics on overflow. */
  writeRecord(data: string | Buffer): boolean { return this.enqueue(data, true) }
  write(data: string | Buffer): void { this.enqueue(data, false) }

  private enqueue(data: string | Buffer, record: boolean): boolean {
    if (this.closed || this.failed) return false
    const size = Buffer.byteLength(data)
    if (record && size > this.options.maxBytes) return false
    if (this.queued + size > QUEUE_BYTES || this.queue.length >= QUEUE_ITEMS) return false
    if (!size) return true
    this.queue.push({ data: Buffer.from(data), record })
    this.queued += size
    if (!this.running) this.start()
    return true
  }

  private start(): void {
    const ready = this.initialized ? Promise.resolve() : this.initialize()
    this.running = ready.then(async () => {
      while (this.queue.length) {
        const batch = this.queue
        this.queue = []
        await this.append(batch)
      }
    }).catch(() => {
      // After a partial append the file may end mid-record. Do not join
      // another JSON line to it, or exceed the cap on a failed rotation.
      // A failed first open wrote nothing. Let a later line try again.
      this.failed = this.initialized
      this.queued = 0
      this.queue = []
    }).finally(() => {
      this.running = undefined
      if (this.queue.length) this.start()
    })
  }

  private async append(entries: Entry[]): Promise<void> {
    const chunks: Buffer[] = []
    let length = 0
    const flush = async (): Promise<void> => {
      await appendFile(this.path, Buffer.concat(chunks, length))
      this.queued -= length
      length = 0
      chunks.length = 0
    }
    for (const { data, record } of entries) {
      let offset = 0
      while (offset < data.length) {
        const left = this.options.maxBytes - this.bytes
        if (left <= 0 || (record && left < data.length)) {
          if (length) await flush()
          await this.rotate()
          continue
        }
        const n = Math.min(left, data.length - offset)
        chunks.push(data.subarray(offset, offset + n))
        this.bytes += n
        offset += n
        length += n
        if (length >= BATCH_BYTES) await flush()
      }
    }
    if (length) await flush()
  }

  async drain(): Promise<void> { while (this.running) await this.running }

  close(): Promise<void> {
    this.closed = true
    return this.drain()
  }
}
