// Output of one stream of a foreground command. Up to INLINE_BYTES is returned
// as is. Beyond that the whole stream goes to a file on this machine, where the
// model's Read and Grep can open it, and the result carries the head, the tail
// and the file path. Native Claude Code also keeps the full output in a file;
// returning only a capped head lost the end of long logs (INC-2026-0121).
import { randomBytes } from 'node:crypto'
import fs, { type FileHandle } from 'node:fs/promises'
import { assertPrivateDirectoryStat, shellStorage } from '../../utils/shell-storage'
import path from 'node:path'
import { STAT_CONCURRENCY } from './fs-shared'
import { StringDecoder } from 'node:string_decoder'

export const INLINE_BYTES = 100 * 1024
export const HEAD_BYTES = 40 * 1024
export const TAIL_BYTES = 40 * 1024
/** A runaway command cannot fill the disk: the file stops growing here. */
export const FILE_CAP_BYTES = 256 * 1024 * 1024
/** Saved outputs older than this are removed. */
export const STALE_MS = 24 * 3600_000
/** All saved outputs together stay under this; the oldest go first. */
export const DIRECTORY_CAP_BYTES = 1024 * 1024 * 1024
/** Files a running command is still writing; never removed by a sweep. */
const activeFiles = new Set<string>()

export function outputDirectory(): string {
  return shellStorage('output')
}

/** Removes saved outputs older than STALE_MS, then the oldest ones until the
 *  rest fit in DIRECTORY_CAP_BYTES. Runs when the extension starts and before
 *  each new file, so the directory stays bounded however long the host runs.
 *  Returns the number of files removed. */
export async function sweepOutputDirectory(
  directory: string = outputDirectory(),
  now: number = Date.now(),
  capBytes: number = DIRECTORY_CAP_BYTES,
): Promise<number> {
  let names: string[]
  try {
    assertPrivateDirectoryStat(await fs.lstat(directory))
    names = await fs.readdir(directory)
  } catch {
    return 0
  }
  let removed = 0
  const kept: Array<{ file: string; size: number; mtime: number }> = []
  const inspect = async (name: string) => {
    const file = path.join(directory, name)
    if (activeFiles.has(file)) return
    try {
      const stat = await fs.stat(file)
      if (!stat.isFile()) return
      if (now - stat.mtimeMs <= STALE_MS) return { file, size: stat.size, mtime: stat.mtimeMs }
      await fs.unlink(file)
      removed++
    } catch {
      /* in use or already gone */
    }
  }
  for (let i = 0; i < names.length; i += STAT_CONCURRENCY) {
    const batch = await Promise.all(names.slice(i, i + STAT_CONCURRENCY).map(inspect))
    for (const entry of batch) if (entry) kept.push(entry)
  }
  let total = kept.reduce((sum, entry) => sum + entry.size, 0)
  kept.sort((a, b) => a.mtime - b.mtime)
  for (const entry of kept) {
    if (total <= capBytes) break
    try {
      await fs.unlink(entry.file)
      total -= entry.size
      removed++
    } catch {
      /* in use or already gone */
    }
  }
  return removed
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

/** Text of `head` without a trailing partial UTF-8 character. */
function decodeHead(head: Buffer): string {
  return new StringDecoder('utf8').write(head)
}

/** Text of `tail` without a leading partial UTF-8 character. */
function decodeTail(tail: Buffer): string {
  let start = 0
  while (start < tail.length && start < 4 && (tail[start]! & 0xc0) === 0x80) start++
  return tail.subarray(start).toString('utf8')
}

export class StreamCapture {
  private inline = Buffer.alloc(0)
  private pending = 0
  private total = 0
  private fd: FileHandle | null = null
  private writing?: Promise<void>
  private file: string | null = null
  private written = 0
  private saveError: string | null = null
  private head: Buffer | null = null
  private tail: Buffer | null = null
  private cursor = 0

  constructor(
    private readonly label: string,
    private readonly directory: string = outputDirectory(),
  ) {}

  /** Pause the producer until the returned write finishes. Inline chunks need no I/O. */
  push(chunk: Buffer): Promise<void> | void {
    if (!chunk.length) return
    const before = this.total
    this.total += chunk.length
    if (this.total <= INLINE_BYTES) {
      // Many small pipe reads must not pin a separate backing store per byte.
      if (this.total > this.inline.length) {
        const size = Math.max(1024, this.total, this.inline.length * 2)
        const next = Buffer.allocUnsafe(Math.min(size, INLINE_BYTES))
        this.inline.copy(next, 0, 0, before)
        this.inline = next
      }
      chunk.copy(this.inline, before)
      return
    }
    // A final pipe event may arrive during a write. Keep the ring and file
    // in stream order even when the child exits with data still buffered.
    const data = Buffer.from(chunk)
    this.writing = (this.writing ?? Promise.resolve()).then(() => this.append(data, before))
    return this.writing
  }

  private async append(chunk: Buffer, before: number): Promise<void> {
    if (this.head === null) {
      await this.overflow(this.inline.subarray(0, before), chunk)
      this.inline = Buffer.alloc(0)
      return
    }
    // The tail ring also holds the unsaved suffix. Flush before overwriting it.
    if (this.pending + chunk.length > TAIL_BYTES) await this.flushPending()
    if (chunk.length >= TAIL_BYTES) await this.save(chunk)
    else if (this.fd !== null && this.written < FILE_CAP_BYTES) this.pending += chunk.length
    this.keepTail(chunk)
  }

  private async flushPending(): Promise<void> {
    if (!this.pending) return
    const start = this.cursor - this.pending
    this.pending = 0
    if (start < 0) await this.save(this.tail!.subarray(TAIL_BYTES + start))
    if (this.cursor) await this.save(this.tail!.subarray(Math.max(start, 0), this.cursor))
  }

  get bytes(): number {
    return this.total
  }

  private async overflow(prefix: Buffer, last: Buffer): Promise<void> {
    this.head = Buffer.concat([prefix, last], HEAD_BYTES)
    this.tail = Buffer.alloc(TAIL_BYTES)
    try {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
      await sweepOutputDirectory(this.directory)
      assertPrivateDirectoryStat(await fs.lstat(this.directory))
      this.file = path.join(this.directory, `${this.label}-${process.pid}-${randomBytes(6).toString('hex')}.txt`)
      activeFiles.add(this.file)
      this.fd = await fs.open(this.file, 'wx', 0o600)
    } catch (err) {
      if (this.file) activeFiles.delete(this.file)
      this.saveError = err instanceof Error ? err.message : String(err)
      this.file = null
    }
    await this.save(prefix)
    this.keepTail(prefix)
    await this.save(last)
    this.keepTail(last)
  }

  private async save(chunk: Buffer): Promise<void> {
    if (this.fd === null) return
    const room = FILE_CAP_BYTES - this.written
    if (room <= 0) return
    const part = chunk.length > room ? chunk.subarray(0, room) : chunk
    try {
      for (let offset = 0; offset < part.length;) {
        const { bytesWritten: n } = await this.fd.write(part, offset, part.length - offset)
        if (!n) throw new Error('write returned zero bytes')
        this.written += n
        offset += n
      }
    } catch (err) {
      this.saveError = err instanceof Error ? err.message : String(err)
      await this.close()
    }
  }

  private keepTail(chunk: Buffer): void {
    const tail = this.tail!
    if (chunk.length >= TAIL_BYTES) {
      chunk.copy(tail, 0, chunk.length - TAIL_BYTES)
      this.cursor = 0
      return
    }
    const copied = chunk.copy(tail, this.cursor)
    if (copied < chunk.length) chunk.copy(tail, 0, copied)
    this.cursor = (this.cursor + chunk.length) % TAIL_BYTES
  }

  private async close(): Promise<void> {
    if (this.fd === null) return
    try {
      await this.fd.close()
    } catch (err) {
      this.saveError ??= err instanceof Error ? err.message : String(err)
    }
    this.fd = null
    if (this.file) activeFiles.delete(this.file)
  }

  private savedLocation(): string {
    if (!this.file) return `The full output could not be saved (${this.saveError ?? 'unknown error'}).`
    if (this.saveError) return `Saved ${this.written} bytes to ${this.file} before an I/O error (${this.saveError}).`
    if (this.written < this.total) {
      return `The first ${formatSize(this.written)} were saved to ${this.file} (the file stops at ${formatSize(FILE_CAP_BYTES)}).`
    }
    return `Full output saved to ${this.file}; read it with Read (offset/limit) or search it with Grep.`
  }

  /** The text returned to the model. Closes the file. */
  async finish(): Promise<string> {
    await this.writing
    if (this.head === null) return this.inline.toString('utf8', 0, this.total)
    await this.flushPending()
    await this.close()
    const ring = this.tail!
    const tail = this.cursor ? Buffer.concat([ring.subarray(this.cursor), ring.subarray(0, this.cursor)]) : ring
    const omitted = this.total - this.head.length - tail.length
    const where = this.savedLocation()
    return (
      `${decodeHead(this.head)}\n\n... [${formatSize(omitted)} omitted] ...\n\n${decodeTail(tail)}` +
      `\n[Output too large: ${formatSize(this.total)}. Showing the first ${formatSize(HEAD_BYTES)} and the last ${formatSize(TAIL_BYTES)}. ${where}]`
    )
  }
}
