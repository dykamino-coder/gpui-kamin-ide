import { randomUUID } from 'node:crypto'
import { createWriteStream, promises as fs, type WriteStream } from 'node:fs'
import path from 'node:path'
import { retryHeld } from './held-file.js'

// A complete, closed file replaces the destination in one rename. The
// temporary file belongs to this transfer only after exclusive open.
export class TranscriptFile {
  readonly stream: WriteStream
  private readonly temp: string
  private opened = false
  private readonly closed: Promise<void>

  constructor(private readonly target: string) {
    this.temp = path.join(path.dirname(target), '.bridge-' + randomUUID() + '.part')
    this.stream = createWriteStream(this.temp, { flags: 'wx', mode: 0o600, highWaterMark: 2 * 1024 * 1024 })
    this.stream.once('open', () => { this.opened = true })
    this.closed = new Promise(resolve => { this.stream.once('close', resolve) })
  }

  async finish(expected: number, error?: string): Promise<{ error?: string }> {
    if (error) this.stream.destroy()
    await this.closed
    try {
      if (!error && this.stream.writableFinished && this.stream.bytesWritten === expected) {
        await retryHeld(() => fs.rename(this.temp, this.target))
        return {}
      }
      error ||= 'Incomplete transcript'
    } catch (cause) { error = String(cause) }
    if (this.opened) {
      try { await fs.unlink(this.temp) }
      catch (cause) { error += '; temporary file cleanup failed: ' + String(cause) }
    }
    return { error }
  }
}
