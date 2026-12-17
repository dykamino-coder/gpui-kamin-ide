import fs from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

/** A command captures its boundary synchronously before native Enter. All
 * subsequent observation is asynchronous and guarded against re-arm/close. */
export class JournalCursor {
  private generation = 0
  private offset = 0
  private identity = ''
  private modified = 0
  private beginning = Buffer.alloc(0)
  private boundary = Buffer.alloc(0)
  private tail = ''
  private decoder = new StringDecoder('utf8')
  private continuous = false
  checkpoint = 'inactive'
  caughtUp = true

  constructor(private readonly file: string) {}

  cancel(): void {
    this.generation++
    this.continuous = false
    this.tail = ''
    this.decoder = new StringDecoder('utf8')
    this.caughtUp = true
    this.checkpoint = 'inactive'
  }

  arm(): void {
    this.cancel()
    this.caughtUp = false
    let fd: number | undefined
    try {
      fd = fs.openSync(this.file, 'r')
      const stat = fs.fstatSync(fd)
      this.identity = `${stat.dev}:${stat.ino}`
      this.offset = stat.size
      this.modified = stat.mtimeMs
      const sample = (offset: number, length: number) => {
        const bytes = Buffer.alloc(length)
        if (fs.readSync(fd!, bytes, 0, length, offset) !== length) throw new Error('Unreadable journal boundary')
        return bytes
      }
      this.beginning = sample(0, Math.min(this.offset, 4096))
      this.boundary = sample(Math.max(0, this.offset - 4096), Math.min(this.offset, 4096))
      this.continuous = true
    } catch {
      this.continuous = false
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  async read(): Promise<string[] | undefined> {
    if (!this.continuous) return
    const generation = this.generation
    const offset = this.offset
    let fd: fs.promises.FileHandle | undefined
    try {
      fd = await fs.promises.open(this.file, 'r')
      const stat = await fd.stat()
      const sample = async (position: number, length: number) => {
        const bytes = Buffer.alloc(length)
        const { bytesRead } = await fd!.read(bytes, 0, length, position)
        if (bytesRead !== length) throw new Error('Unreadable journal boundary')
        return bytes
      }
      const beginning = await sample(0, this.beginning.length)
      const boundary = await sample(Math.max(0, offset - 4096), Math.min(offset, 4096))
      if (generation !== this.generation) return
      if (
        `${stat.dev}:${stat.ino}` !== this.identity ||
        stat.size < offset ||
        (stat.size === offset && stat.mtimeMs !== this.modified) ||
        !beginning.equals(this.beginning) ||
        !boundary.equals(this.boundary)
      )
        throw new Error('Journal continuity lost')
      const bytes = Buffer.alloc(Math.min(stat.size - offset, 64 * 1024))
      const { bytesRead } = bytes.length ? await fd.read(bytes, 0, bytes.length, offset) : { bytesRead: 0 }
      const nextBeginning = await sample(0, Math.min(offset + bytesRead, 4096))
      if (generation !== this.generation) return
      this.offset += bytesRead
      this.modified = stat.mtimeMs
      this.beginning = nextBeginning
      this.boundary = Buffer.concat([boundary, bytes.subarray(0, bytesRead)]).subarray(-4096)
      const lines = (this.tail + this.decoder.write(bytes.subarray(0, bytesRead))).split('\n')
      this.tail = lines.pop()!.slice(-4096)
      this.caughtUp = this.offset === stat.size && !this.tail
      this.checkpoint = `${this.identity}:${stat.size}:${stat.mtimeMs}:${this.offset}`
      return lines
    } catch {
      if (generation === this.generation) {
        this.continuous = false
        this.caughtUp = false
        this.checkpoint = 'discontinuous'
      }
    } finally {
      await fd?.close()
    }
  }
}
