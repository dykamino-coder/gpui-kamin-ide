// A settings file of the client. One that cannot be read is no empty file: the
// next save would replace what the user had. It is moved aside, the user is
// told what that means, and until it could be moved nothing is saved over it.
import fs from 'fs'
import path from 'path'
import { keepUnreadable, readJsonFile, UnreadableStateError, writeFileDurably } from './durable-file'

async function tell(text: string): Promise<void> {
  const { humanWindow } = await import('../human-window')
  await humanWindow.showWarningMessage(text)
}

export class SettingsFile {
  /** Unreadable and still in its place. */
  private inTheWay = false
  private told = false

  /** `lost`: what the user has to do again, in a sentence of its own. */
  constructor(readonly file: string, private readonly lost: string) {}

  /** The stored object; undefined when there is none, 'unreadable' when it could not be read. */
  read(): Record<string, unknown> | 'unreadable' | undefined {
    try {
      const value = readJsonFile(this.file)
      if (value === undefined) return undefined
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new UnreadableStateError(this.file, new Error('unexpected content'))
      return value as Record<string, unknown>
    } catch (error) {
      const kept = keepUnreadable(this.file)
      this.inTheWay = !kept
      const where = kept ? ` The old file is kept as ${path.basename(kept)}.` : ''
      console.error(`[bridge] ${error instanceof Error ? error.message : String(error)}${where}`)
      if (!this.told) {
        this.told = true
        void tell(`Bridge could not read ${path.basename(this.file)}. ${this.lost}${where}`)
          .catch(() => { /* no notice host: the line above stays */ })
      }
      return 'unreadable'
    }
  }

  /** Throws when the file did not reach the disk. */
  save(value: unknown): void {
    if (this.inTheWay && fs.existsSync(this.file) && !keepUnreadable(this.file))
      throw new Error('the unreadable file could not be moved aside')
    this.inTheWay = false
    writeFileDurably(this.file, JSON.stringify(value, null, 2))
  }

  /** False when the file did not reach the disk; the cause is logged. */
  write(value: unknown): boolean {
    try {
      this.save(value)
      return true
    } catch (error) {
      console.error(`[bridge] ${path.basename(this.file)} was not saved:`, error instanceof Error ? error.message : error)
      return false
    }
  }
}
