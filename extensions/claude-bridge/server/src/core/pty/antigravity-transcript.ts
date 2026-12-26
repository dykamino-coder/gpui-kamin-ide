// Turns agy's transcript.jsonl (one line is one step, see antigravity-steps.ts)
// into the common journal. A step's record is keyed by its step_index, so a
// repeated line, a shortened file that is read again and a resume give no
// duplicates. Broken lines and unknown statuses go to diagnostics.
import fs from 'node:fs'
import { hash } from 'node:crypto'
import type { AntigravityImports } from './antigravity-import-reader'
import { StepMediaReader } from './antigravity-media'
import { NativeTranscriptFile } from './antigravity-native-file'
import { nativeStep, type NativeStep } from './antigravity-native-step'
import { AntigravityProjectionLog } from './antigravity-projection-log'
import { migrateSource, type Replay } from './antigravity-source-migration'
import { projectStep, type AntigravityEntry, type StepContext } from './antigravity-step-entries'
import { StepLedger } from './antigravity-step-ledger'
import { AntigravityStepStream } from './antigravity-step-stream'
import type { PersonWaits } from './person-waits'

export class AntigravityTranscript extends AntigravityProjectionLog {
  private readonly native: NativeTranscriptFile
  private readonly media = new StepMediaReader()
  /** A rewritten file read again: the steps projected before (moved to
   *  `${output}.steps.prev`), up to the first changed one or rewindUntil. */
  private previous: StepLedger | null = null
  private rewindUntil = 0
  private readonly stream = new AntigravityStepStream()
  streaming?: (entry: AntigravityEntry & { __streaming: true; __streamingActiveBlock: number }) => void
  thinking?: (index: number) => { thinkingDurationMs?: number; thinkingExpanded?: boolean }
  /** Asked when a compaction step is projected: `manual` for the chat's own `/compact`. */
  compactTrigger?: () => 'manual' | 'auto'
  rewound?: () => void
  waits?: PersonWaits

  constructor(
    input: string,
    output: string,
    nativeId: string,
    private readonly diagnostic: (reason: string) => void,
    /** The slash commands agy puts before a request in one of its modes. */
    private readonly modeCommands: readonly string[] = [],
    private readonly imports?: AntigravityImports,
    private readonly replay?: Replay,
  ) {
    super(input, output, nativeId)
    // Offsets and step digests belong to one representation of native history:
    // never carry those of one file into another on resume.
    if (!replay && this.cursor.output && this.sourceChanged()) {
      const migrated = migrateSource({ input, output, cursor: this.cursor, project: (...of) => this.projected(...of) })
      this.ledger = migrated.ledger
      this.cursor = migrated.cursor
      this.saveCursor()
    }
    this.cursor.source = input
    this.native = new NativeTranscriptFile(input, this.cursor.input)
  }

  /** `source` projected whole into `output`, as this conversation projects. */
  private projected(source: string, output: string, replay: Replay) {
    const mapper = new AntigravityTranscript(
      source,
      output,
      this.nativeId,
      this.diagnostic,
      this.modeCommands,
      this.imports,
      replay,
    )
    for (let before = -1; before !== mapper.bytesRead;) {
      before = mapper.bytesRead
      mapper.drain()
    }
    return { cursor: mapper.cursor, ledger: mapper.ledger, caughtUp: mapper.caughtUp }
  }

  observation() {
    return this.native.observation()
  }
  get caughtUp(): boolean {
    return this.native.caughtUp
  }
  get bytesRead(): number {
    return this.native.bytesRead
  }

  /** Step records this projection keeps in memory (the rest stay on disk). */
  get residentSteps(): number {
    return this.ledger.resident + (this.previous?.resident ?? 0)
  }

  /** One bounded pass over the new steps; an open line waits for the next. */
  drain(): void {
    if (!fs.existsSync(this.input)) return
    const fd = fs.openSync(this.input, 'r')
    let output: number | undefined
    try {
      // A rewind can grow the file. Check the seal too and deduplicate
      // replayed steps by index and content.
      const size = fs.fstatSync(fd).size
      if (this.native.rewritten(fd, size, this.cursor)) this.restart(size)
      if (this.native.readTo(size)) return
      output = fs.openSync(this.output, 'a')
      let chunks: string[] = []
      let chunkBytes = 0
      const flush = () => {
        if (!chunkBytes) return
        fs.writeFileSync(output!, chunks.join(''))
        chunks = []
        chunkBytes = 0
      }
      const emit = (encoded: string) => {
        chunks.push(encoded)
        chunkBytes += Buffer.byteLength(encoded)
        if (chunkBytes >= 65536) flush()
      }
      this.native.read(fd, this.cursor, (line, end) => this.consume(line, end, emit))
      flush()
      this.cursor.seal = this.native.sealAt(fd, this.cursor.input)
      this.saveCursor()
      // After the cursor: a crash before this line loses only the duplicate guard.
      this.ledger.flush()
      if (!this.previous) fs.rmSync(`${this.output}.steps.prev`, { force: true })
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
    this.rewindUntil = size
    // Only the steps the rewritten file still holds stay projected. The old
    // ledger stays readable aside until the new one replaces it.
    const steps = `${this.output}.steps`
    this.previous = this.ledger
    if (this.ledger.file === steps && fs.existsSync(steps)) this.ledger.moveTo(`${steps}.prev`)
    this.ledger = StepLedger.fresh(steps)
    this.cursor.input = 0
    this.cursor.ordinal = 0
    this.native.restart(0)
  }

  /** On rewind, continue from the replaced message's parent. Steps from
   * `index` onward belong to the abandoned branch. */
  private fork(index: number, parent = this.ledger.get(index)?.parent): void {
    this.stream.clear()
    this.diagnostic('native conversation rewound')
    // An older projection without parents: the chat keeps both branches.
    if (parent !== undefined) this.cursor.parent = parent
    this.ledger.dropFrom(index)
    this.cursor.calls = []
    this.cursor.gaps = []
    this.cursor.branch = (this.cursor.branch ?? 0) + 1
    this.rewound?.()
  }

  /** Native DB snapshots use the same identities/projection as journal steps,
   * but cannot advance the durable cursor, parent chain or tool-call state. */
  preview(step: { step_index: number; content: string; thinking: string }): void {
    try {
      this.consume(JSON.stringify({ ...step, type: 'PLANNER_RESPONSE', status: 'GENERATING' }), 0, () => {
        throw new Error('A native planner preview cannot write durable history')
      })
    } finally {
      this.imports?.close()
    }
  }

  private consume(line: string, offset: number, emit: (encoded: string) => void): false | void {
    const step = nativeStep(line, this.diagnostic)
    if (!step) return
    const { row, index, unfinished } = step
    if (index !== null && this.imports?.has(index)) return
    const hasMedia = Array.isArray(row.media) && row.media.length > 0
    const mediaKey = hasMedia || (index !== null && !unfinished) ? hash('sha256', line) : ''
    const digest = mediaKey.slice(0, 16)
    // A duplicate can outlive its offloaded file. Never block later rows on it.
    const old = index !== null && !unfinished ? this.previous?.get(index) : undefined
    const known = index !== null && !unfinished ? this.ledger.get(index) : undefined
    const rewritten = !!this.previous && offset <= this.rewindUntil
    const fork = !rewritten && known && known.digest !== digest && row.type === 'USER_INPUT'
    if (index !== null && !fork && (this.previous ? old?.digest === digest : known)) {
      this.stream.finish(index)
      if (old) this.ledger.set(index, old)
      return
    }
    const media = hasMedia ? this.media.read(this.input, row, mediaKey, this.diagnostic) : []
    if (!media) return false
    if (index !== null && !unfinished) {
      this.stream.finish(index)
      // A different user message at a known index marks agy's /rewind fork.
      if (fork || this.previous) Object.assign(this.cursor, { children: [], renderedFiles: [], finishedImages: [] })
      if (fork) this.fork(index, known.parent)
      else if (this.previous) {
        // Only commit a changed branch once its first row's media is ready.
        this.previous = null
        if (old) this.fork(index, old.parent)
        else {
          this.cursor.calls = []
          this.cursor.gaps = []
          if (known) return
        }
      }
      this.ledger.set(index, { digest, parent: this.cursor.parent })
    }
    this.project(step, offset, media, emit)
  }

  /** Write the entries of a step that is new here, or show it while it grows. */
  private project(
    { row, index, unfinished }: NativeStep,
    offset: number,
    media: NonNullable<StepContext['resolvedMedia']>,
    emit: (encoded: string) => void,
  ): void {
    const branch = this.cursor.branch ? `:b${this.cursor.branch}` : '' // written again after a fork: own uuids
    const ordinal = this.cursor.ordinal ?? 0
    if (!unfinished) this.cursor.ordinal = ordinal + 1
    const logicalKey = index !== null ? `step:${index}${branch}` : `record:${ordinal}${branch}`
    const key = index === null && this.replay?.legacyOffsets ? `offset:${offset}` : logicalKey
    let entryOrdinal = 0
    const write = (entry: AntigravityEntry, chain = true) => {
      this.replay?.origins.set(entry.uuid, `${logicalKey}:${entryOrdinal++}`)
      const encoded = `${JSON.stringify(chain && this.waits ? this.waits.onto([entry])[0] : entry)}\n`
      emit(encoded)
      this.cursor.output += Buffer.byteLength(encoded)
      if (chain) this.cursor.parent = entry.uuid
    }
    if (index !== null && row.type === 'PLANNER_RESPONSE') Object.assign(row, this.thinking?.(index))
    const context = {
      nativeId: this.nativeId,
      jobs: this.cursor,
      input: this.input,
      modeCommands: this.modeCommands,
      resolvedMedia: media,
      key,
      index,
      calls: (this.cursor.calls ??= []),
      gaps: (this.cursor.gaps ??= []),
      parent: () => this.cursor.parent,
      write,
      turnNote: (uuid, text, level, interrupted = false) => {
        if (this.claimTurnNote(level, interrupted)) write(this.noteEntry(uuid, text, level, interrupted, row))
      },
      turnStarted: () => this.beginTurn(),
      compactTrigger: () => this.compactTrigger?.() ?? 'auto',
      diagnostic: this.diagnostic,
    } satisfies StepContext
    if (unfinished) {
      if (index !== null && !this.ledger.has(index) && this.streaming) this.stream.project(row, context, this.streaming)
    } else projectStep(row, context)
  }
}
