// Проекция transcript.jsonl agy (одна строка — один шаг траектории, схема в
// antigravity-steps.ts) в единый журнал. Запись шага ключуется его step_index:
// повтор строки, перечитывание укороченного файла и возобновление не дают
// дублей. Битые строки и неизвестные статусы — в диагностике.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { antigravityMedia } from './antigravity-media'
import { ENGINE_CONTEXT_SUBTYPE, ENGINE_COST_SUBTYPE } from '../../shared/engine-accounting'
import type { ContentBlock } from '../../shared/jsonl-types'
import { mediaData } from '../conversation/media'
import { FINISHED_STATUSES, HIDDEN_STATUSES, UNFINISHED_STATUSES } from './antigravity-steps'
import { AntigravityStepStream } from './antigravity-step-stream'
import { StepLedger, stepRecordLine } from './antigravity-step-ledger'
import {
  projectStep,
  stepMedia,
  type AntigravityEntry,
  type NoteLevel as Level,
  type PendingCall,
} from './antigravity-step-entries'

/** turnError/turnInterrupted — the turn already shows that note (from a step or
 *  a hook), so it shows once. */
type Cursor = {
  source?: string
  ordinal?: number
  input: number
  output: number
  parent: string | null
  calls?: PendingCall[]
  turnError?: boolean
  turnInterrupted?: boolean
  gaps?: number[]
  /** The conversation's total cost agy reported last (Status `cost.total_usd`). */
  costUsd?: number
  costInput?: number
  /** The context tokens agy counted last (Status `context_window`: used_percentage × context_window_size). */
  contextTokens?: number
  contextInput?: number
  title?: string
  thinkingExpanded?: boolean
  /** How many times agy's /rewind forked the conversation: the entries of a
   *  step index written again get new uuids. */
  branch?: number
  /** The last bytes read before `input` (base64): a rewritten file of any
   *  length no longer has them there. */
  seal?: string
}
/** Enough of the last consumed line (its timestamp and content end) that a
 *  rewritten file cannot repeat it at the same offset by chance. */
const SEAL_BYTES = 64
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isCall = (c: unknown): c is PendingCall =>
  object(c) &&
  typeof c.id === 'string' &&
  Number.isSafeInteger(c.after) &&
  (c.k === undefined || Number.isSafeInteger(c.k))

export class AntigravityTranscript {
  private cursor: Cursor = { input: 0, output: 0, parent: null }
  private position = 0
  private pending: Buffer[] = []
  private readonly media = new Map<string, { blocks?: ContentBlock[]; retryAt: number }>()
  /** Projected steps on disk in `${output}.steps`, read in pages: step_index →
   *  digest of its line and the chat's last entry before it (its parent; null:
   *  the root), where a /rewind to that step continues from. */
  private ledger: StepLedger
  /** A rewritten file read again: the steps projected before (moved to
   *  `${output}.steps.prev`), up to the first changed one or rewindUntil. */
  private previous: StepLedger | null = null
  private rewindUntil = 0
  private readonly stream = new AntigravityStepStream()
  streaming?: (entry: AntigravityEntry & { __streaming: true; __streamingActiveBlock: number }) => void
  thinking?: (index: number) => { thinkingDurationMs?: number; thinkingExpanded?: boolean }
  /** Реально прочитанные байты: тест проверяет отсутствие повторного чтения. */
  bytesRead = 0
  /** Asked when a compaction step is projected: `manual` for the chat's own `/compact`. */
  compactTrigger?: () => 'manual' | 'auto'
  /** Native history replaced an earlier turn, rather than merely closing a picker. */
  rewound?: () => void

  constructor(
    readonly input: string,
    readonly output: string,
    private readonly nativeId: string,
    private readonly diagnostic: (reason: string) => void,
    /** The slash commands agy puts before a request in one of its modes. */
    private readonly modeCommands: readonly string[] = [],
    private readonly importedStep: (index: number) => boolean = () => false,
    private readonly replay?: { legacyOffsets?: boolean; origins: Map<string, string> },
  ) {
    fs.mkdirSync(path.dirname(output), { recursive: true })
    const steps = `${output}.steps`
    // A rewritten file moved the ledger aside and the process stopped before
    // the new one was written: the old one still matches the saved cursor.
    if (fs.existsSync(`${steps}.prev`)) {
      if (fs.existsSync(steps)) fs.rmSync(`${steps}.prev`, { force: true })
      else fs.renameSync(`${steps}.prev`, steps)
    }
    fs.rmSync(`${steps}.next`, { force: true })
    this.ledger = StepLedger.fresh(steps)
    try {
      const saved: unknown = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
      if (
        !object(saved) ||
        !Number.isSafeInteger(saved.input) ||
        !Number.isSafeInteger(saved.output) ||
        Number(saved.input) < 0 ||
        Number(saved.output) < 0 ||
        !(saved.parent === null || typeof saved.parent === 'string') ||
        !(saved.calls === undefined || (Array.isArray(saved.calls) && saved.calls.every(isCall))) ||
        !(saved.gaps === undefined || (Array.isArray(saved.gaps) && saved.gaps.every(Number.isSafeInteger))) ||
        !(saved.branch === undefined || Number.isSafeInteger(saved.branch)) ||
        !(saved.seal === undefined || typeof saved.seal === 'string')
      )
        throw new Error('Invalid cursor')
      this.cursor = saved as Cursor
      // A source migration can have replaced the projection before its new
      // checkpoint was saved. Repeating it must precede the old size check.
      if (!this.sourceChanged()) {
        if (fs.statSync(output).size < Number(saved.output)) throw new Error('Projection is truncated')
        fs.truncateSync(output, this.cursor.output)
      }
      // Read in pages: only a window of the newest steps stays in memory.
      if (!this.sourceChanged() && fs.existsSync(steps)) this.ledger = StepLedger.load(steps)
    } catch (error) {
      // Older empty projections have no cursor until their first committed step.
      // Only that empty state is recoverable; never reset uncommitted history.
      if (
        fs.existsSync(`${output}.cursor`) ||
        (fs.existsSync(output) &&
          (fs.statSync(output).size > 0 ||
            (fs.existsSync(`${output}.steps`) && fs.statSync(`${output}.steps`).size > 0)))
      )
        throw error
      fs.writeFileSync(output, '', { mode: 0o600 })
      fs.writeFileSync(steps, '', { mode: 0o600 })
      this.ledger = StepLedger.load(steps)
      this.saveCursor()
    }
    // Offsets and step digests belong to one representation of native history.
    // Older versions projected transcript.jsonl, whose DONE rows are previews.
    // Never carry those offsets into transcript_full.jsonl on resume.
    if (!this.replay && this.cursor.output && this.sourceChanged()) this.migrateSource()
    this.cursor.source = input
    this.position = this.cursor.input
  }

  private sourceChanged(): boolean {
    return this.cursor.source !== undefined
      ? this.cursor.source !== this.input
      : path.basename(this.input) === 'transcript_full.jsonl'
  }

  /** Rebuild native entries by logical turn identity, preserving everything
   * absent from the native source at its original anchor. The old checkpoint
   * remains authoritative until the replacement and its step ledger exist;
   * either projection can therefore be recognised after an interrupted rename. */
  private migrateSource(): void {
    const read = (file: string): AntigravityEntry[] =>
      fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    const temporary: string[] = []
    const project = (source: string, suffix: string, legacyOffsets = false) => {
      const output = `${this.output}.migrate-${suffix}`
      for (const file of [
        output,
        `${output}.cursor`,
        `${output}.cursor.tmp`,
        `${output}.steps`,
        `${output}.steps.prev`,
        `${output}.steps.next`,
      ]) {
        temporary.push(file)
        if (fs.existsSync(file)) fs.unlinkSync(file)
      }
      const origins = new Map<string, string>()
      const mapper = new AntigravityTranscript(
        source,
        output,
        this.nativeId,
        this.diagnostic,
        this.modeCommands,
        this.importedStep,
        {
          origins,
          legacyOffsets,
        },
      )
      while (true) {
        const before = mapper.bytesRead
        mapper.drain()
        if (mapper.bytesRead === before) break
      }
      return { mapper, origins, rows: read(output) }
    }
    try {
      if (!fs.existsSync(this.input)) throw new Error('Full native transcript unavailable for migration')
      const prior = this.cursor.source ?? path.join(path.dirname(this.input), 'transcript.jsonl')
      const old = project(prior, 'old', true)
      const stable = project(prior, 'stable')
      const full = project(this.input, 'full')
      const origins = new Map([...old.origins, ...stable.origins, ...full.origins])
      const byIdentity = new Map(full.rows.map((entry) => [full.origins.get(entry.uuid)!, entry]))
      const existing = read(this.output)
      if (!full.mapper.caughtUp || (!full.rows.length && (old.rows.length || stable.rows.length)))
        throw new Error('Full native transcript incomplete for migration')
      const existingNative = new Map<string, AntigravityEntry>()
      const anchored = new Map<string | null, AntigravityEntry[]>()
      const retained = new Set<string>()
      let anchor: string | null = null
      for (const entry of existing) {
        const identity = origins.get(entry.uuid)
        if (identity) {
          if (byIdentity.has(identity)) anchor = identity
          existingNative.set(identity, entry)
        } else if (!retained.has(entry.uuid)) {
          retained.add(entry.uuid)
          const list = anchored.get(anchor) ?? []
          list.push(entry)
          anchored.set(anchor, list)
        }
      }
      // A syntactically complete prefix is still not the full source. Keep
      // the existing projection and cursor until every known native entry is
      // represented; a format migration must never masquerade as a rewind.
      if ([...existingNative.keys()].some((identity) => !byIdentity.has(identity)))
        throw new Error('Full native transcript incomplete for migration')
      const remap = (uuid: string | null) => (uuid && byIdentity.get(origins.get(uuid)!)?.uuid) || uuid
      const byUuid = new Map(existing.map((entry) => [entry.uuid, entry]))
      const chain = new Set<string>()
      for (let uuid = this.cursor.parent; uuid && !chain.has(uuid); uuid = byUuid.get(uuid)?.parentUuid ?? null)
        chain.add(uuid)
      // Native parentage is authoritative. Retained Bridge chain entries are
      // spliced after their native anchor, including before newly discovered
      // turns which were never present in the old projection.
      const tails = new Map<string | null, string>()
      const parent = (uuid: string | null) => tails.get(remap(uuid)) ?? remap(uuid)
      const merged: AntigravityEntry[] = []
      const append = (entry: AntigravityEntry) =>
        merged.push({ ...entry, parentUuid: parent(entry.parentUuid ?? null) })
      const observations = (identity: string | null, nativeUuid: string | null) => {
        for (const entry of anchored.get(identity) ?? []) {
          append(entry)
          if (chain.has(entry.uuid)) tails.set(nativeUuid, entry.uuid)
        }
      }
      observations(null, null)
      for (const entry of full.rows) {
        const identity = full.origins.get(entry.uuid)!
        const compactMetadata = existingNative.get(identity)?.compactMetadata
        append(compactMetadata ? { ...entry, compactMetadata } : entry)
        observations(identity, entry.uuid)
      }
      const encoded = merged.map((entry) => JSON.stringify(entry) + '\n').join('')
      fs.writeFileSync(`${this.output}.migrate`, encoded, { mode: 0o600 })
      fs.renameSync(`${this.output}.migrate`, this.output)
      fs.copyFileSync(`${full.mapper.output}.steps`, `${this.output}.steps`)
      const previous = this.cursor
      this.cursor = {
        ...full.mapper.cursor,
        source: this.input,
        output: Buffer.byteLength(encoded),
        parent: parent(full.mapper.cursor.parent),
        costUsd: previous.costUsd,
        contextTokens: previous.contextTokens,
        title: previous.title,
        thinkingExpanded: previous.thinkingExpanded,
      }
      // Persist remapped parents as well as the native duplicate ledger, page by page.
      const steps = `${this.output}.steps`
      const fd = fs.openSync(`${steps}.next`, 'w', 0o600)
      try {
        for (const [index, record] of full.mapper.ledger.records())
          fs.writeSync(
            fd,
            stepRecordLine(index, record.parent === undefined ? record : { ...record, parent: parent(record.parent) }),
          )
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(`${steps}.next`, steps)
      this.ledger = StepLedger.load(steps)
      this.saveCursor()
    } finally {
      for (const file of temporary) if (fs.existsSync(file)) fs.unlinkSync(file)
    }
  }

  /** Один проход ограничен 4 МиБ; полная запись сохраняется между проходами. */
  get checkpoint(): string {
    try {
      const stat = fs.statSync(this.input)
      return `${stat.size}:${stat.mtimeMs}:${this.position}`
    } catch {
      return 'missing'
    }
  }

  /** Step records this projection keeps in memory (the rest stay on disk). */
  get residentSteps(): number {
    return this.ledger.resident + (this.previous?.resident ?? 0)
  }

  get caughtUp(): boolean {
    try {
      return this.position === fs.statSync(this.input).size && !this.pending.length
    } catch {
      return false
    }
  }

  drain(): void {
    if (!fs.existsSync(this.input)) return
    const fd = fs.openSync(this.input, 'r')
    let output: number | undefined
    try {
      // agy rewrote the file (a rewind): read it again from the start; steps
      // already projected are recognised by step_index and content. A
      // rewritten file is not always shorter: the new message can make it as
      // long as before, and reading on from the old offset lost that message.
      const size = fs.fstatSync(fd).size
      if (size < this.position || !this.sealHolds(fd)) this.restart(size)
      if (size === this.position) return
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
      const buffer = Buffer.allocUnsafe(65536)
      reading: for (let budget = 4 * 1024 * 1024; budget > 0;) {
        const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, budget), this.position)
        if (!n) break
        budget -= n
        this.bytesRead += n
        let start = 0
        for (let i = 0; i < n; i++) {
          if (buffer[i] !== 10) continue
          const part = buffer.subarray(start, i)
          const line = Buffer.concat([...this.pending, part])
            .toString('utf8')
            .trim()
          if (line && this.consume(line, this.position + i + 1, emit) === false) {
            // The media bytes must exist before this row is acknowledged.
            this.position = this.cursor.input
            this.pending = []
            break reading
          }
          this.pending = []
          this.cursor.input = this.position + i + 1
          start = i + 1
        }
        const rest = buffer.subarray(start, n)
        if (rest.length) this.pending.push(Buffer.from(rest))
        this.position += n
      }
      flush()
      this.cursor.seal = this.sealAt(fd, this.cursor.input)
      this.saveCursor()
      // After the cursor: a crash before this line loses only the duplicate guard.
      this.ledger.flush()
      if (!this.previous) fs.rmSync(`${this.output}.steps.prev`, { force: true })
    } finally {
      if (output !== undefined) fs.closeSync(output)
      fs.closeSync(fd)
    }
  }

  /** A new turn began (the PreInvocation hook): its error and interruption
   *  notes are not yet shown. */
  turnStarted(): void {
    this.cursor.turnError = false
    this.cursor.turnInterrupted = false
    this.saveCursor()
  }

  /** A Bridge note about the turn from a hook: its error, or its interruption
   *  (`interruptedByUser`). Shown once per turn, whether the CLI's own step for
   *  it came before or comes after; placed after what the CLI wrote. */
  note(kind: string, level: Level, text: string, interruptedByUser = false): void {
    this.drain()
    const uuid = createHash('sha256').update(`${this.nativeId}:note:${kind}:${this.cursor.input}`).digest('hex')
    if (!this.claimTurnNote(level, interruptedByUser)) return
    const encoded = `${JSON.stringify(this.noteEntry(uuid, text, level, interruptedByUser))}\n`
    fs.appendFileSync(this.output, encoded)
    this.cursor.output += Buffer.byteLength(encoded)
    this.cursor.parent = uuid
    this.saveCursor()
  }

  /** Native thinking preference is bookkeeping and does not advance the chain. */
  thinkingDisplay(expanded: boolean): void {
    if (this.cursor.thinkingExpanded === expanded) return
    this.drain()
    this.cursor.thinkingExpanded = expanded
    const entry = {
      type: 'system',
      subtype: 'engine_thinking_display',
      thinkingExpanded: expanded,
      uuid: createHash('sha256').update(`${this.nativeId}:thinking:${this.cursor.output}:${expanded}`).digest('hex'),
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      timestamp: new Date().toISOString(),
    }
    const encoded = `${JSON.stringify(entry)}\n`
    fs.appendFileSync(this.output, encoded)
    this.cursor.output += Buffer.byteLength(encoded)
    this.saveCursor()
  }

  /** The CLI's generated title is bookkeeping and does not advance the chain. */
  title(title: string): void {
    if (!title || this.cursor.title === title) return
    this.drain()
    this.cursor.title = title
    const entry = {
      type: 'ai-title',
      uuid: createHash('sha256').update(`${this.nativeId}:title:${this.cursor.output}:${title}`).digest('hex'),
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      aiTitle: title,
      timestamp: new Date().toISOString(),
    }
    const encoded = `${JSON.stringify(entry)}\n`
    fs.appendFileSync(this.output, encoded)
    this.cursor.output += Buffer.byteLength(encoded)
    this.saveCursor()
  }

  /** Record an explicit user /rename title in the projected transcript. */
  customTitle(title: string): void {
    if (!title) return
    this.drain()
    const entry = {
      type: 'custom-title',
      uuid: createHash('sha256').update(`${this.nativeId}:custom-title:${this.cursor.output}:${title}`).digest('hex'),
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      customTitle: title,
      timestamp: new Date().toISOString(),
    }
    const encoded = `${JSON.stringify(entry)}\n`
    fs.appendFileSync(this.output, encoded)
    this.cursor.output += Buffer.byteLength(encoded)
    this.saveCursor()
  }

  /** Preserve native observations; all consumers fold the same conversation
   * maximum. A transient lower reading cannot reset a conversation's total. */
  cost(totalUsd: number, estimated: boolean): void {
    if (!Number.isFinite(totalUsd) || totalUsd < 0) return
    this.drain()
    const saved = this.cursor.costUsd
    if (saved === totalUsd && this.cursor.costInput === this.cursor.input) return
    this.cursor.costUsd = totalUsd
    this.cursor.costInput = this.cursor.input
    {
      const uuid = createHash('sha256').update(`${this.nativeId}:cost:${this.cursor.output}:${totalUsd}`).digest('hex')
      const entry = {
        type: 'system',
        subtype: ENGINE_COST_SUBTYPE,
        uuid,
        parentUuid: this.cursor.parent,
        sessionId: this.nativeId,
        engine: 'antigravity',
        timestamp: new Date().toISOString(),
        costUsd: totalUsd,
        costMode: 'cumulative',
        ...(estimated ? { estimated: true } : {}),
      }
      const encoded = `${JSON.stringify(entry)}\n`
      fs.appendFileSync(this.output, encoded)
      this.cursor.output += Buffer.byteLength(encoded)
    }
    this.saveCursor()
  }

  /** agy's own count of its context window (what its /context shows and its
   *  auto-compaction compares, 30.7k where the model's usage says 22.5k) and
   *  the window it counts in. Each new count becomes one bookkeeping line
   *  after the turn's usage, so the chat's meter reads agy's figure; a zero
   *  is a count like any other. */
  context(tokens: number, window: number | null = null): void {
    if (!Number.isSafeInteger(tokens) || tokens < 0) return
    this.drain()
    if (this.cursor.contextTokens === tokens && this.cursor.contextInput === this.cursor.input) return
    this.cursor.contextTokens = tokens
    this.cursor.contextInput = this.cursor.input
    const uuid = createHash('sha256').update(`${this.nativeId}:context:${this.cursor.output}:${tokens}`).digest('hex')
    const entry = {
      type: 'system',
      subtype: ENGINE_CONTEXT_SUBTYPE,
      uuid,
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      timestamp: new Date().toISOString(),
      contextTokens: tokens,
      ...(window !== null && Number.isSafeInteger(window) && window > 0 ? { contextWindow: window } : {}),
    }
    const encoded = `${JSON.stringify(entry)}\n`
    fs.appendFileSync(this.output, encoded)
    this.cursor.output += Buffer.byteLength(encoded)
    this.saveCursor()
  }

  /** False when the turn already shows this kind of note. */
  private claimTurnNote(level: Level, interrupted: boolean): boolean {
    const key = interrupted ? 'turnInterrupted' : level === 'error' ? 'turnError' : null
    if (!key) return true
    if (this.cursor[key]) return false
    this.cursor[key] = true
    return true
  }

  private noteEntry(uuid: string, text: string, level: Level, interruptedByUser: boolean, timestamp?: string) {
    return {
      type: 'system',
      uuid,
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      timestamp: timestamp ?? new Date().toISOString(),
      content: text,
      level,
      ...(interruptedByUser ? { interruptedByUser } : {}),
    } satisfies AntigravityEntry
  }

  private sealAt(fd: number, end: number): string | undefined {
    const length = Math.min(end, SEAL_BYTES)
    if (!length) return undefined
    const bytes = Buffer.alloc(length)
    return fs.readSync(fd, bytes, 0, length, end - length) === length ? bytes.toString('base64') : undefined
  }

  /** The bytes last acknowledged are still where they were read. A cursor
   *  without a seal (an older projection) is taken as it is. */
  private sealHolds(fd: number): boolean {
    return this.cursor.seal === undefined || this.sealAt(fd, this.cursor.input) === this.cursor.seal
  }

  private restart(size: number): void {
    this.diagnostic('native transcript rewritten')
    this.cursor.seal = undefined
    this.rewindUntil = size
    // Only the steps the rewritten file still holds stay projected. The old
    // ledger stays readable aside until the new one replaces it.
    const steps = `${this.output}.steps`
    this.previous = this.ledger
    if (this.ledger.file === steps && fs.existsSync(steps)) this.ledger.moveTo(`${steps}.prev`)
    this.ledger = StepLedger.fresh(steps)
    this.position = 0
    this.cursor.input = 0
    this.cursor.ordinal = 0
    this.pending = []
  }

  /** agy rewound the conversation to the message at `index`: the new message
   *  continues from that message's parent, as a Claude rewind writes a second
   *  prompt under the same parent (the chat then shows only the new branch).
   *  The steps from `index` on belong to the branch left behind. */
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

  private saveCursor(): void {
    fs.writeFileSync(`${this.output}.cursor.tmp`, JSON.stringify(this.cursor), { mode: 0o600 })
    fs.renameSync(`${this.output}.cursor.tmp`, `${this.output}.cursor`)
  }

  /** Whether the step at `index` was projected already: a repeated line, or a
   *  rewritten file read again. In a rewritten file the first changed step is
   *  where the conversation was rewound to: it and the later steps are new. */
  private seen(index: number, digest: string): boolean {
    const previous = this.previous
    if (previous) {
      const old = previous.get(index)
      // Kept with the parent it had, also when agy writes the kept steps after
      // its first (shorter) write.
      if (old?.digest === digest) {
        this.ledger.set(index, old)
        return true
      }
      this.previous = null
      // The first step the chat showed with other content, in the rewritten
      // part or written after it: the conversation was rewound to it. The
      // new branch continues from the parent that step had, the last step
      // left unchanged, as the append-mode fork and a Claude rewind do.
      if (old) this.fork(index, old.parent)
      else {
        this.cursor.calls = []
        this.cursor.gaps = []
      }
    }
    return this.ledger.has(index)
  }

  /** Native DB snapshots use the same identities/projection as journal steps,
   * but cannot advance the durable cursor, parent chain or tool-call state. */
  preview(step: { step_index: number; content: string; thinking: string }): void {
    this.consume(JSON.stringify({ ...step, type: 'PLANNER_RESPONSE', status: 'GENERATING' }), 0, () => {
      throw new Error('A native planner preview cannot write durable history')
    })
  }

  private consume(line: string, offset: number, emit: (encoded: string) => void): false | void {
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      this.diagnostic('invalid JSON')
      return
    }
    if (!object(row) || typeof row.type !== 'string' || typeof row.status !== 'string') {
      this.diagnostic('non-step record')
      return
    }
    const status = row.status
    const index = Number.isSafeInteger(row.step_index) && Number(row.step_index) >= 0 ? Number(row.step_index) : null
    const unfinished = UNFINISHED_STATUSES.has(status)
    // A cleared or invalid step is not shown, but it holds its step_index: the
    // projection still counts it (projectStep), so it is keyed like any step.
    if (HIDDEN_STATUSES.has(status) && index === null) return
    // An unknown status may be a new intermediate one: wait for a final line.
    if (!unfinished && !FINISHED_STATUSES.has(status) && !HIDDEN_STATUSES.has(status)) {
      this.diagnostic(`unknown step status ${status.slice(0, 40)}`)
      return
    }
    if (index !== null && this.importedStep(index)) return
    let media: ContentBlock[]
    const mediaKey = createHash('sha256').update(line).digest('hex')
    try {
      const cached = this.media.get(mediaKey)
      if (cached?.blocks) media = cached.blocks
      else {
        if (cached && Date.now() < cached.retryAt) return false
        media = Array.isArray(row.media)
          ? row.media.flatMap((item) =>
              object(item) && typeof item.uri === 'string' && (item.uri.startsWith('file:') || item.uri.startsWith('/'))
                ? antigravityMedia(this.input, { ...row, media: [item] }, this.diagnostic, true)
                : stepMedia({ ...row, media: [item] }),
            )
          : []
        if (media.some((b) => (b.type === 'image' || b.type === 'attachment') && b.source.type === 'url')) {
          this.media.set(mediaKey, { retryAt: Infinity })
          void Promise.all(
            media.map(async (b) =>
              b.type === 'image' || b.type === 'attachment' ? { ...b, source: await mediaData(b) } : b,
            ),
          ).then(
            (blocks) => this.media.set(mediaKey, { blocks, retryAt: 0 }),
            () => {
              this.media.set(mediaKey, { retryAt: Date.now() + 5000 })
              this.diagnostic('media data unavailable; native row not acknowledged')
            },
          )
          return false
        }
      }
    } catch {
      this.diagnostic('media data unavailable; native row not acknowledged')
      return false
    }
    this.media.delete(mediaKey)
    if (index !== null && !unfinished) {
      this.stream.finish(index)
      const digest = createHash('sha256').update(line).digest('hex').slice(0, 16)
      // agy's /rewind (live 1.5.20, 02.12) keeps the file and appends the new
      // message at the step_index of the message rewound to, then numbers on
      // from there. A user message at a projected index with other content is
      // that fork; any other repeated index stays a repeated line.
      const rewritten = !!this.previous && offset <= this.rewindUntil
      const known = this.ledger.get(index)?.digest
      if (!rewritten && known !== undefined && known !== digest && row.type === 'USER_INPUT') this.fork(index)
      else if (this.seen(index, digest)) return
      this.ledger.set(index, { digest, parent: this.cursor.parent })
    }
    // Entries of a step written again after a fork get their own uuids.
    const branch = this.cursor.branch ? `:b${this.cursor.branch}` : ''
    const ordinal = this.cursor.ordinal ?? 0
    if (!unfinished) this.cursor.ordinal = ordinal + 1
    const logicalKey = index !== null ? `step:${index}${branch}` : `record:${ordinal}${branch}`
    const key = index === null && this.replay?.legacyOffsets ? `offset:${offset}` : logicalKey
    let entryOrdinal = 0
    const timestamp = typeof row.created_at === 'string' ? row.created_at : undefined
    const write = (entry: AntigravityEntry, chain = true) => {
      this.replay?.origins.set(entry.uuid, `${logicalKey}:${entryOrdinal++}`)
      const encoded = `${JSON.stringify(entry)}\n`
      emit(encoded)
      this.cursor.output += Buffer.byteLength(encoded)
      if (chain) this.cursor.parent = entry.uuid
    }
    const step = row as Record<string, unknown> & { type: string; status: string }
    if (index !== null && row.type === 'PLANNER_RESPONSE') Object.assign(step, this.thinking?.(index))
    const context = {
      nativeId: this.nativeId,
      modeCommands: this.modeCommands,
      resolvedMedia: media,
      key,
      index,
      calls: (this.cursor.calls ??= []),
      gaps: (this.cursor.gaps ??= []),
      parent: () => this.cursor.parent,
      write,
      turnNote: (uuid, text, level, interrupted = false) => {
        if (this.claimTurnNote(level, interrupted)) write(this.noteEntry(uuid, text, level, interrupted, timestamp))
      },
      turnStarted: () => {
        this.cursor.turnError = false
        this.cursor.turnInterrupted = false
      },
      compactTrigger: () => this.compactTrigger?.() ?? 'auto',
      diagnostic: this.diagnostic,
      media: (step) => antigravityMedia(this.input, step, this.diagnostic),
    } satisfies import('./antigravity-step-entries').StepContext
    if (unfinished) {
      if (index !== null && !this.ledger.has(index) && this.streaming)
        this.stream.project(step, context, this.streaming)
    } else projectStep(step, context)
  }
}

/** Append a Bridge-owned switch marker to a stopped Antigravity projection and
 *  advance its cursor atomically so the next start does not truncate it away. */
export function appendAntigravityTranscriptMarker(
  output: string,
  marker: import('../conversation/switch-record').SwitchMarkerEntry,
): () => void {
  const cursorFile = `${output}.cursor`
  if (!fs.existsSync(output) || !fs.existsSync(cursorFile)) return () => {}
  const prevCursorRaw = fs.readFileSync(cursorFile, 'utf8')
  let cursor: Cursor
  try {
    cursor = JSON.parse(prevCursorRaw) as Cursor
  } catch {
    return () => {}
  }
  const prevOutput = cursor.output
  const entry = { ...marker, parentUuid: cursor.parent }
  const encoded = `${JSON.stringify(entry)}\n`
  fs.appendFileSync(output, encoded, { mode: 0o600 })
  cursor.output += Buffer.byteLength(encoded)
  cursor.parent = entry.uuid
  const tmp = `${cursorFile}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(cursor), { mode: 0o600 })
  fs.renameSync(tmp, cursorFile)
  return () => {
    try {
      fs.truncateSync(output, prevOutput)
      fs.writeFileSync(tmp, prevCursorRaw, { mode: 0o600 })
      fs.renameSync(tmp, cursorFile)
    } catch {
      /* best effort */
    }
  }
}
