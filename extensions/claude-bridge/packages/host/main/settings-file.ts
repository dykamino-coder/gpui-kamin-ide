// A settings file of the client. One that cannot be read is no empty file: the
// next save would replace what the user had. The user is told what that means.
// Reading leaves it in its place, so that every reader and the next start know
// of it; a save moves it aside first, and without that nothing is saved. One
// that says what protects the user is not replaced at all.
import { enqueueState, jsonChunks, replaceFile, syncParent } from '../state-writer'
import { retryHeld } from '@kamin/bridge-client/node'
import fs from 'fs'
import path from 'path'
import { keepUnreadable, parseState, readJsonFile, readStateText, UnreadableStateError } from './durable-file'
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { errorText } from '@kamin/bridge-contracts/error-text'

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

export type SettingsEdit = (data: Record<string, any>) => boolean | void | Promise<boolean | void>

export class SettingsFile {
  /** What the last read could not read. */
  private failed: UnreadableStateError | undefined

  /** A snapshot built from defaults must not replace a file we never saw. */
  get blocked(): boolean { return !!this.failed && !this.failed.damaged }

  private told = false

  /** `lost`: what the user has to do again, in a sentence of its own.
   *  `restore`: for a file whose content can be made again from elsewhere. */
  constructor(readonly file: string, private readonly lost: string, private readonly replaceable = true, private readonly restore?: () => Restored) {}

  private object(value: unknown): Record<string, unknown> | undefined {
    if (value !== undefined && !isRecord(value))
      throw new UnreadableStateError(this.file, new Error('unexpected content'), true)
    this.failed = undefined
    this.told = false
    return value as Record<string, unknown> | undefined
  }

  /** Read inside the write queue so another edit cannot replace a field
   *  between this one reading its value and committing its change. */
  change(edit: SettingsEdit, follow?: () => Promise<void>) {
    let previous: string | undefined
    return this.commit(async () => {
      let data: Record<string, unknown>
      try {
        previous = await readStateText(this.file)
        data = this.object(parseState(this.file, previous ?? '{}'))!
      } catch (error) {
        if (!(error instanceof UnreadableStateError)) throw error
        if (!this.replaceable) throw new Error(`mend or delete ${this.file} first`)
        this.failed = error
        this.say(`Bridge could not read ${path.basename(this.file)}. The next change keeps the old file beside the new one.`)
        data = this.restore?.().value ?? {}
      }
      return await edit(data) === false ? undefined : data
    }, follow && (async () => {
      // Keep the registry queue until the dependent file commits or the
      // previous registry is restored. Never enqueue behind ourselves.
      try { await follow() } catch (error) {
        try {
          if (previous !== undefined) await replaceFile(this.file, previous)
          else {
            await retryHeld(() => fs.promises.unlink(this.file))
            await syncParent(this.file)
          }
        } catch (rollback) {
          throw new AggregateError([error, rollback], 'Failed to restore ' + path.basename(this.file))
        }
        throw error
      }
    }))
  }

  /** The stored object; undefined when there is none, 'unreadable' when it could not be read. */
  read(): Record<string, unknown> | 'unreadable' | undefined {
    try { return this.readNow() } catch (error) { return this.unreadable(error) }
  }

  /** Wait before exposing a snapshot. Never publish defaults between attempts. */
  readWhenFree() {
    try { return this.readNow() }
    catch (error) {
      if (!(error instanceof UnreadableStateError) || error.damaged) return this.unreadable(error)
      return retryHeld(async () => this.readNow()).catch(failure => this.unreadable(failure))
    }
  }

  private readNow() {
    return this.pending ? this.pending() : this.object(readJsonFile(this.file))
  }

  private unreadable(error: unknown): Record<string, unknown> | 'unreadable' {
    if (!(error instanceof UnreadableStateError)) throw error
    this.failed = error
    if (!error.damaged) {
      this.say(`KBridge could not open ${path.basename(this.file)}. It will stay unchanged. Reopen the window when the file is available.`)
      return 'unreadable'
    }
    const restored = this.restore?.()
    if (!this.told) console.error(`[bridge] ${errorText(error)}`)
    if (restored?.value) {
      this.rebuild(restored.value, restored.text)
      return restored.value
    }
    this.say(`Bridge could not read ${path.basename(this.file)}. ${restored?.text ?? this.lost}${this.replaceable ? ' The next change keeps the old file beside the new one.' : ''}`)
    return 'unreadable'
  }

  /** Once, until the file is read again. */
  private say(text: string): void {
    if (this.told) return
    this.told = true
    void tell(text.replaceAll('  ', ' ')).catch(() => { /* no notice host: the line in the log stays */ })
  }

  /** A second reader can use reconstructed entries immediately. Recheck
   *  the file in the queue in case another edit has already repaired it. */
  private rebuild(value: Record<string, unknown>, text = '') {
    const copy = structuredClone(value)
    const read = () => structuredClone(copy)
    this.pending = read
    void this.commit(async () => {
      try {
        this.object(parseState(this.file, await fs.promises.readFile(this.file, 'utf8')))
        return undefined
      } catch (error) {
        if (!(error instanceof UnreadableStateError)) throw error
        this.failed = error
        return copy
      }
    }, () => {
      this.say(`Bridge could not read ${path.basename(this.file)} and made it again. ${text} The old file is kept beside it.`)
    }).catch(() => this.say(this.lost)).finally(() => {
      if (this.pending === read) this.pending = undefined
    })
  }

  /** A connection becomes visible only after its exact snapshot commits. */
  commit(snapshot: () => unknown, publish?: () => void, group?: unknown, delayMs = 0): Promise<void> {
    return enqueueState(this.file, async () => {
      const result = snapshot()
      const value = result instanceof Promise ? await result : result
      if (value === undefined) return
      if (this.failed) {
        if (!this.failed.damaged) throw this.failed
        await keepUnreadable(this.file)
        this.failed = undefined
      }
      await replaceFile(this.file, jsonChunks(copyJson(value), true))
      return publish?.()
    }, group, delayMs)
  }

  private pending?: () => Record<string, unknown>

  write(value: Record<string, unknown> | (() => Record<string, unknown>)): Promise<boolean> {
    if (this.blocked) return Promise.resolve(false)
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
