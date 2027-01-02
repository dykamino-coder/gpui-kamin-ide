//! Проекция шагов живого журнала и восстановления с общими правилами ветвления.
import { hash } from 'node:crypto'
import type { AntigravityImports } from './antigravity-import-reader'
import { nativeStep, type NativeStep } from './antigravity-native-step'
import { AntigravityHistory } from './antigravity-history'
import type { Replay } from './antigravity-source-migration'
import { projectStep, type AntigravityEntry, type StepContext } from './antigravity-step-entries'
import { retainPendingCalls } from './antigravity-results'
import { AntigravityStepStream } from './antigravity-step-stream'
import type { PersonWaits } from './person-waits'

export class AntigravityTranscript extends AntigravityHistory {
  protected readonly stream = new AntigravityStepStream()
  streaming?: Parameters<AntigravityStepStream['project']>[2]
  thinking?: (index: number) => { thinkingDurationMs?: number; thinkingExpanded?: boolean }
  /** Asked when a compaction step is projected: `manual` for the chat's own `/compact`. */
  compactTrigger?: () => 'manual' | 'auto'
  rewound?: () => void
  waits?: PersonWaits

  constructor(
    input: string,
    output: string,
    nativeId: string,
    diagnostic: (reason: string) => void,
    /** The slash commands agy puts before a request in one of its modes. */
    private readonly modeCommands: readonly string[] = [],
    imports?: AntigravityImports,
    replay?: Replay,
  ) {
    super(input, output, nativeId, diagnostic, imports, replay)
  }

  protected async projected(source: string, output: string, replay: Replay) {
    const mapper = new AntigravityTranscript(
      source,
      output,
      this.nativeId,
      this.diagnostic,
      this.modeCommands,
      this.imports,
      replay,
    )
    await mapper.restore()
    return { cursor: mapper.cursor, ledger: mapper.ledger, caughtUp: mapper.caughtUp }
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

  protected consume(line: string, offset: number, emit: (encoded: string) => void): false | void {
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
    const rewritten = this.cursor.rewindUntil !== undefined && offset <= this.cursor.rewindUntil
    const fork = !rewritten && known && known.digest !== digest && row.type === 'USER_INPUT'
    if (index !== null && !fork && (this.previous ? old?.digest === digest : known)) {
      this.stream.finish(index)
      if (old) this.ledger.set(index, old)
      return
    }
    const media = hasMedia ? (this.history ?? this.media).read(this.input, row, mediaKey, this.diagnostic) : []
    if (!media) return false
    if (index !== null && !unfinished) {
      this.stream.finish(index)
      // A different user message at a known index marks agy's /rewind fork.
      if (fork || this.previous) {
        Object.assign(this.cursor, { children: [], renderedFiles: [], finishedImages: [] })
        this.previous = null
        delete this.cursor.rewindUntil
        if (fork) this.fork(index, known.parent)
        else if (old) this.fork(index, old.parent)
        else {
          retainPendingCalls(this.cursor, this.ledger)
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
      this.replay?.record(entry.uuid, `${logicalKey}:${entryOrdinal++}`)
      if (this.replay?.indexOnly) {
        if (chain) this.cursor.parent = entry.uuid
        return
      }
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
