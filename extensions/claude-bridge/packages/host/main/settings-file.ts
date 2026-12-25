// A settings file of the client. One that cannot be read is no empty file: the
// next save would replace what the user had. The user is told what that means.
// Reading leaves it in its place, so that every reader and the next start know
// of it; a save moves it aside first, and without that nothing is saved. One
// that says what protects the user is not replaced at all.
import fs from 'fs'
import path from 'path'
import { keepUnreadable, readJsonFile, UnreadableStateError, writeFileDurably } from './durable-file'

async function tell(text: string): Promise<void> {
  const { humanWindow } = await import('../human-window')
  await humanWindow.showWarningMessage(text)
}

export class SettingsFile {
  /** What the last read could not read. */
  private inTheWay = false
  private told = false

  /** `lost`: what the user has to do again, in a sentence of its own. */
  constructor(readonly file: string, private readonly lost: string, private readonly replaceable = true) {}

  /** The stored object; undefined when there is none, 'unreadable' when it could not be read. */
  read(): Record<string, unknown> | 'unreadable' | undefined {
    try {
      const value = readJsonFile(this.file)
      if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value)))
        throw new UnreadableStateError(this.file, new Error('unexpected content'))
      this.inTheWay = this.told = false
      return value as Record<string, unknown> | undefined
    } catch (error) {
      this.inTheWay = true
      if (!this.told) {
        this.told = true
        console.error(`[bridge] ${error instanceof Error ? error.message : String(error)}`)
        void tell(`Bridge could not read ${path.basename(this.file)}. ${this.lost}${this.replaceable ? ' The next change keeps the old file beside the new one.' : ''}`)
          .catch(() => { /* no notice host: the line above stays */ })
      }
      return 'unreadable'
    }
  }

  /** Throws when the file did not reach the disk. */
  save(value: unknown): void {
    if (!this.replaceable && this.read() === 'unreadable') throw new Error(`mend or delete ${this.file} first`)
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
