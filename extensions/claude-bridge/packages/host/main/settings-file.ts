// A settings file of the client. One that cannot be read is no empty file: the
// next save would replace what the user had. The user is told what that means.
// Reading leaves it in its place, so that every reader and the next start know
// of it; a save moves it aside first, and without that nothing is saved. One
// that says what protects the user is not replaced at all.
import { enqueueState, jsonChunks, replaceFile } from '../state-writer'
import fs from 'fs'
import path from 'path'
import { keepUnreadable, readJsonFile, UnreadableStateError, writeFileDurably } from './durable-file'

// Own every mutable record across serializer yields. Large strings are
// immutable and can be shared without a structured clone of their bytes.
function copyJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyJson)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyJson(item)]))
}

async function tell(text: string): Promise<void> {
  const { humanWindow } = await import('../human-window')
  await humanWindow.showWarningMessage(text)
}

/** What could be made again of a damaged file. */
export interface Restored {
  /** Missing: nothing. */
  value?: Record<string, unknown>
  /** What the person has to do still. */
  text?: string
}

export class SettingsFile {
  /** What the last read could not read. */
  private inTheWay = false
  private told = false

  /** `lost`: what the user has to do again, in a sentence of its own.
   *  `restore`: for a file whose content can be made again from elsewhere. */
  constructor(readonly file: string, private readonly lost: string, private readonly replaceable = true, private readonly restore?: () => Restored) {}

  /** The stored object; undefined when there is none, 'unreadable' when it could not be read. */
  read(): Record<string, unknown> | 'unreadable' | undefined {
    if (this.pending) return this.pending()
    try {
      const value = readJsonFile(this.file)
      if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value)))
        throw new UnreadableStateError(this.file, new Error('unexpected content'), true)
      this.inTheWay = this.told = false
      return value as Record<string, unknown> | undefined
    } catch (error) {
      this.inTheWay = true
      // A file that is only locked or forbidden for now is whole.
      const restored = error instanceof UnreadableStateError && error.damaged ? this.restore?.() : undefined
      if (!this.told) console.error(`[bridge] ${error instanceof Error ? error.message : String(error)}`)
      if (restored?.value) {
        try { this.save(restored.value) } catch { this.say(this.lost); return 'unreadable' }
        this.say(`Bridge could not read ${path.basename(this.file)} and made it again. ${restored.text ?? ''} The old file is kept beside it.`)
        return restored.value
      }
      this.say(`Bridge could not read ${path.basename(this.file)}. ${restored?.text ?? this.lost}${this.replaceable ? ' The next change keeps the old file beside the new one.' : ''}`)
      return 'unreadable'
    }
  }

  /** Once, until the file is read again. */
  private say(text: string): void {
    if (this.told) return
    this.told = true
    void tell(text.replaceAll('  ', ' ')).catch(() => { /* no notice host: the line in the log stays */ })
  }

  /** Throws when the file did not reach the disk. */
  save(value: unknown): void {
    if (!this.replaceable && this.read() === 'unreadable') throw new Error(`mend or delete ${this.file} first`)
    if (this.inTheWay && fs.existsSync(this.file) && !keepUnreadable(this.file))
      throw new Error('the unreadable file could not be moved aside')
    this.inTheWay = false
    writeFileDurably(this.file, JSON.stringify(value, null, 2))
  }

  /** A connection becomes visible only after its exact snapshot commits. */
  commit(snapshot: () => unknown, publish?: () => void, group?: unknown, delayMs = 0): Promise<void> {
    return enqueueState(this.file, async () => {
      const value = snapshot()
      if (value === undefined) return
      if (this.inTheWay) {
        await keepUnreadable(this.file, true)
        this.inTheWay = false
      }
      await replaceFile(this.file, jsonChunks(copyJson(value), true))
      publish?.()
    }, group, delayMs)
  }

  private pending?: () => Record<string, unknown>

  write(value: Record<string, unknown> | (() => Record<string, unknown>)): Promise<boolean> {
    const snapshot = typeof value === 'function' ? value : () => value
    this.pending = snapshot
    // The conversation ID and title arrive on adjacent socket turns.
    const delayMs = typeof value === 'function' ? 20 : 0
    return this.commit(snapshot, undefined, this, delayMs).then(() => true, error => {
      console.error(`[bridge] ${path.basename(this.file)} was not saved:`, error instanceof Error ? error.message : error)
      return false
    }).finally(() => { if (this.pending === snapshot) this.pending = undefined })
  }
}
