// Reading agy's transcript.jsonl as it grows: whole lines from the last
// acknowledged one on, and whether the file was rewritten under the reader.
import fs from 'node:fs'
import type { Cursor } from './antigravity-cursor'

/** Enough of the last consumed line (its timestamp and content end) that a
 *  rewritten file cannot repeat it at the same offset by chance. */
const SEAL_BYTES = 64
/** One pass reads this much; an incomplete line waits for the next pass. */
const PASS_BYTES = 4 * 1024 * 1024

export class NativeTranscriptFile {
  position: number
  private pending: Buffer[] = []
  /** Bytes really read: a test holds that nothing is read twice. */
  bytesRead = 0

  constructor(
    readonly file: string,
    start: number,
  ) {
    this.position = start
  }

  async observation(): Promise<{ checkpoint: string; caughtUp: boolean }> {
    try {
      const stat = await fs.promises.stat(this.file)
      return {
        checkpoint: `${stat.size}:${stat.mtimeMs}:${this.position}`,
        caughtUp: this.position === stat.size && !this.pending.length,
      }
    } catch {
      return { checkpoint: 'missing', caughtUp: false }
    }
  }

  get caughtUp(): boolean {
    try {
      return this.position === fs.statSync(this.file).size && !this.pending.length
    } catch {
      return false
    }
  }

  /** Every byte up to `size` was read; the last line may still be open. */
  readTo(size: number): boolean {
    return this.position === size
  }

  /** The file is shorter than what was read, or the bytes last acknowledged are
   *  no longer where they were. A cursor without a seal (an older projection)
   *  is taken as it is. */
  rewritten(fd: number, size: number, cursor: Cursor): boolean {
    if (size < this.position) return true
    return cursor.seal !== undefined && this.sealAt(fd, cursor.input) !== cursor.seal
  }

  sealAt(fd: number, end: number): string | undefined {
    const length = Math.min(end, SEAL_BYTES)
    if (!length) return undefined
    const bytes = Buffer.alloc(length)
    return fs.readSync(fd, bytes, 0, length, end - length) === length ? bytes.toString('base64') : undefined
  }

  /** Read again from here on. */
  restart(from: number): void {
    this.position = from
    this.pending = []
  }

  /** One pass over the new lines. `consume` gets a line and the offset after
   *  it; false leaves that line for the next pass. `cursor.input` follows the
   *  acknowledged lines. */
  read(fd: number, cursor: Cursor, consume: (line: string, end: number) => false | void, deadline = Infinity): void {
    const buffer = Buffer.allocUnsafe(65536)
    for (let budget = PASS_BYTES; budget > 0;) {
      const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, budget), this.position)
      if (!n) return
      budget -= n
      this.bytesRead += n
      let start = 0
      for (let i = buffer.indexOf(10); i >= 0 && i < n; i = buffer.indexOf(10, start)) {
        const part = buffer.subarray(start, i)
        const line = (this.pending.length ? Buffer.concat([...this.pending, part]) : part).toString('utf8').trim()
        const end = this.position + i + 1
        if (line && consume(line, end) === false) return this.restart(cursor.input)
        this.pending = []
        cursor.input = end
        start = i + 1
        if (performance.now() >= deadline) {
          this.position += start
          return
        }
      }
      const rest = buffer.subarray(start, n)
      if (rest.length) this.pending.push(Buffer.from(rest))
      this.position += n
      if (performance.now() >= deadline) return
    }
  }
}
