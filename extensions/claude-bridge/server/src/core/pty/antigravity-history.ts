//! Чтение журнала до границы снимка при открытии и по одному проходу при наблюдении.
import fs from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { present } from '../utils/file-state'
import { retryBusy } from './antigravity-busy'
import { HistoryMedia } from './antigravity-history-media'
import type { AntigravityImports } from './antigravity-import-reader'
import { StepMediaReader } from './antigravity-media'
import { NativeTranscriptFile } from './antigravity-native-file'
import { projectionOutput, restoring } from './antigravity-output'
import { AntigravityProjectionLog } from './antigravity-projection-log'
import { migrateSource, type Migration, type Replay } from './antigravity-source-migration'
import { commitSteps } from './antigravity-step-commit'
import { StepLedger } from './antigravity-step-ledger'
import type { AntigravityStepStream } from './antigravity-step-stream'

export abstract class AntigravityHistory extends AntigravityProjectionLog {
  private readonly native: NativeTranscriptFile
  protected readonly media = new StepMediaReader()
  protected history?: HistoryMedia
  protected abstract readonly stream: AntigravityStepStream
  protected abstract consume(line: string, end: number, emit: (encoded: string) => void): false | void
  protected abstract projected(source: string, output: string, replay: Replay): ReturnType<Migration['project']>

  constructor(
    input: string,
    output: string,
    nativeId: string,
    protected readonly diagnostic: (reason: string) => void,
    protected readonly imports?: AntigravityImports,
    protected readonly replay?: Replay,
  ) {
    super(input, output, nativeId)
    this.native = new NativeTranscriptFile(input, this.cursor.input)
  }

  get needsRecovery() {
    return this.damagedCursor || this.sourceChanged() || this.ledger.deferred || !!this.previous?.deferred
  }

  get needsRestore() {
    return this.needsRecovery || (present(this.input) && (this.cursor.retryMedia || !this.native.caughtUp))
  }

  private canRetryMedia() {
    if (!this.cursor.retryMedia || this.previous || this.cursor.branch || !present(this.input)) return false
    const fd = fs.openSync(this.input, 'r')
    try {
      const size = fs.fstatSync(fd).size
      if (this.native.rewritten(fd, size, this.cursor)) return false
      const last = Buffer.alloc(1)
      return size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] === 10
    } finally {
      fs.closeSync(fd)
    }
  }

  async restore() {
    if (restoring.has(this.output)) throw new Error('Antigravity history recovery in progress')
    restoring.add(this.output)
    try {
      await this.readHistory()
    } finally {
      restoring.delete(this.output)
    }
  }

  private async readHistory() {
    const { input, output } = this
    if (this.damagedCursor || this.sourceChanged() || this.canRetryMedia()) {
      const result = await migrateSource({
        input,
        output,
        cursor: this.cursor,
        damaged: this.damagedCursor,
        project: this.projected.bind(this),
      })
      this.ledger = result.ledger
      this.cursor = result.cursor
      this.previous = null
      this.damagedCursor = false
      this.native.restart(this.cursor.input)
      return
    }
    await this.ledger.prepare()
    await this.previous?.prepare()
    if (!present(input)) return
    const end = fs.statSync(input).size
    const history = (this.history = new HistoryMedia(!!this.replay?.indexOnly))
    try {
      for (;;) {
        const before = this.native.position
        await retryBusy(() => this.pass())
        if (history.waiting) {
          await history.waiting
          history.waiting = undefined
        } else if (this.native.position >= end || this.native.position === before) break
        await setImmediate()
      }
    } finally {
      this.history = undefined
    }
  }

  async observation() {
    const state = await this.native.observation()
    return this.reload ? { ...state, caughtUp: false } : state
  }
  get caughtUp(): boolean {
    return !this.reload && this.native.caughtUp
  }
  get bytesRead(): number {
    return this.native.bytesRead
  }

  get residentSteps(): number {
    return this.ledger.resident + (this.previous?.resident ?? 0)
  }

  drain(): void {
    if (restoring.has(this.output)) throw new Error('Antigravity history recovery in progress')
    this.pass()
  }

  private pass() {
    if (this.needsRecovery) throw new Error('Antigravity history requires recovery before reading')
    if (this.reload) {
      this.loadCheckpoint()
      this.cursor.source = this.input
      this.native.restart(this.cursor.input)
      this.media.reset()
      this.stream.clear()
      this.reload = false
    }
    this.cursor.source = this.input
    if (!present(this.input)) return
    // У временной проекции нет читателей. Её указатель нужен только при
    // повторе чтения после SQLITE_BUSY и не требует публикации на каждом проходе.
    const checkpoint = this.replay ? JSON.stringify(this.cursor) : undefined
    const fd = fs.openSync(this.input, 'r')
    let output: number | undefined
    try {
      // A rewind can grow the file. Check the seal and deduplicate replayed steps.
      const size = fs.fstatSync(fd).size
      if (this.native.rewritten(fd, size, this.cursor)) this.restart(size)
      else if (this.native.readTo(size)) return
      if (!this.history) output = fs.openSync(this.output, 'a')
      const { emit, flush } = projectionOutput(output ?? this.output)
      this.native.read(
        fd,
        this.cursor,
        (line, end) => this.consume(line, end, emit),
        this.history ? performance.now() + 4 : Infinity,
      )
      if (this.history?.missing) this.cursor.retryMedia = true
      this.cursor.seal = this.native.sealAt(fd, this.cursor.input)
      const commit = () => {
        if (this.replay) this.ledger.flush()
        else {
          commitSteps(this.output, this.cursor, this.ledger)
          if (!this.previous) fs.rmSync(`${this.output}.steps.prev`, { force: true })
        }
      }
      const writing = flush()
      if (writing)
        return writing.then(commit).catch((error) => {
          this.reload = true
          throw error
        })
      commit()
    } catch (error) {
      // The reader and step ledger may be ahead of the failed write.
      if (checkpoint && (error as NodeJS.ErrnoException).code === 'SQLITE_BUSY')
        fs.writeFileSync(this.output + '.cursor', checkpoint)
      this.reload = true
      throw error
    } finally {
      this.imports?.close()
      if (output !== undefined) fs.closeSync(output)
      fs.closeSync(fd)
    }
  }

  private restart(size: number): void {
    this.diagnostic('native transcript rewritten')
    this.cursor.seal = undefined
    this.media.reset()
    this.cursor.rewindUntil = size
    // Subsequent rewrites before divergence still refer to the original branch.
    const steps = `${this.output}.steps`
    if (!this.previous) {
      this.previous = this.ledger
      if (this.ledger.file === steps && present(steps)) this.ledger.moveTo(steps + '.prev')
    }
    this.ledger = StepLedger.fresh(steps)
    this.cursor.input = 0
    this.cursor.ordinal = 0
    this.native.restart(0)
  }
}
