// The projection of one Antigravity conversation on disk: the chat's entries,
// the cursor they were written up to and the ledger of projected steps, and the
// entries Bridge itself adds between the steps of agy.
import { fileSize, present } from '../utils/file-state'
import fs from 'node:fs'
import path from 'node:path'
import { hash } from 'node:crypto'
import { ENGINE_CONTEXT_SUBTYPE, ENGINE_COST_SUBTYPE } from '@kamin/bridge-contracts/engine-accounting'
import type { SwitchMarkerEntry } from '../conversation/switch-record'
import { noteRowFields } from '../hooks/turn-end'
import type { Cursor } from './antigravity-cursor'
import { checkedCursor } from './antigravity-cursor-validation'
import { finishImage, ownsGeneratedImage } from './antigravity-generator'
import type { AntigravityEntry, NoteLevel, StepRow } from './antigravity-step-entries'
import { StepLedger } from './antigravity-step-ledger'
import { replaceFile } from '../utils/replace-file'

export abstract class AntigravityProjectionLog {
  protected damagedCursor = false
  protected cursor: Cursor = { input: 0, output: 0, parent: null }
  /** Projected steps on disk in `${output}.steps`, read in pages: step_index →
   *  digest of its line and the chat's last entry before it (its parent; null:
   *  the root), where a /rewind to that step continues from. */
  protected ledger: StepLedger
  protected previous: StepLedger | null = null

  constructor(
    readonly input: string,
    readonly output: string,
    protected readonly nativeId: string,
  ) {
    fs.mkdirSync(path.dirname(output), { recursive: true })
    const steps = `${output}.steps`
    fs.rmSync(`${steps}.next`, { force: true })
    this.ledger = StepLedger.fresh(steps)
    try {
      const saved = fs.readFileSync(`${output}.cursor`, 'utf8')
      try {
        this.cursor = checkedCursor(JSON.parse(saved))
      } catch {
        this.damagedCursor = true
        return
      }
      const prior = steps + '.prev'
      if (this.cursor.rewindUntil !== undefined && !this.sourceChanged()) {
        if (!present(prior)) throw new Error('Missing step ledger for pending rewind')
        this.previous = StepLedger.load(prior)
        // Replay the shared prefix if the cursor was saved before the first new ledger.
        if (!present(steps)) {
          this.cursor.input = 0
          this.cursor.seal = undefined
        }
      } else if (present(prior)) {
        if (present(steps)) fs.rmSync(prior)
        else fs.renameSync(prior, steps)
      }
      // A source migration can have replaced the projection before its new
      // checkpoint was saved. Repeating it must precede the old size check.
      if (!this.sourceChanged()) {
        if (fs.statSync(output).size < this.cursor.output) throw new Error('Projection is truncated')
        fs.truncateSync(output, this.cursor.output)
      }
      // Read in pages: only a window of the newest steps stays in memory.
      if (!this.sourceChanged() && present(steps)) this.ledger = StepLedger.load(steps)
    } catch (error) {
      // Older empty projections have no cursor until their first committed step.
      // Only that empty state is recoverable; never reset uncommitted history.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (present(`${output}.cursor`) || fileSize(output) || fileSize(steps)) throw error
      this.cursor.source = this.input
      fs.writeFileSync(output, '', { mode: 0o600 })
      fs.writeFileSync(steps, '', { mode: 0o600 })
      this.ledger = StepLedger.load(steps)
      this.saveCursor()
    }
  }

  /** Project what agy has written since: entries of Bridge follow it. */
  abstract drain(): void

  /** The cursor belongs to another file of the same conversation. */
  protected sourceChanged(): boolean {
    return this.cursor.source !== undefined
      ? this.cursor.source !== this.input
      : path.basename(this.input) === 'transcript_full.jsonl'
  }

  protected saveCursor(): void {
    fs.writeFileSync(`${this.output}.cursor.tmp`, JSON.stringify(this.cursor), { mode: 0o600 })
    fs.renameSync(`${this.output}.cursor.tmp`, `${this.output}.cursor`)
  }

  private append(entry: AntigravityEntry): void {
    const encoded = `${JSON.stringify(entry)}\n`
    fs.appendFileSync(this.output, encoded)
    this.cursor.output += Buffer.byteLength(encoded)
    this.saveCursor()
  }

  /** An entry beside the chain: the steps after it do not continue from it. */
  private observe(kind: string, fields: Pick<AntigravityEntry, 'type'> & Record<string, unknown>, detail = ''): void {
    this.append({
      uuid: hash('sha256', `${this.nativeId}:${kind}:${this.cursor.output}${detail}`),
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      timestamp: new Date().toISOString(),
      ...fields,
    })
  }

  get generatingImage(): boolean {
    return !!this.cursor.children?.length || !!this.cursor.calls?.some((call) => call.image)
  }
  ownsGeneratedImage(file: unknown) {
    return ownsGeneratedImage(this.cursor, file)
  }
  ownsGenerator(id: unknown) {
    return typeof id === 'string' && this.cursor.children?.includes(id) === true
  }
  turnStarted(): void {
    this.beginTurn()
    this.saveCursor()
  }

  /** The next turn may show its own error and its own interruption. */
  protected beginTurn(): void {
    this.cursor.turnError = false
    this.cursor.turnInterrupted = false
  }

  /** A Bridge note about the turn from a hook: its error, or its interruption
   *  (`interruptedByUser`). Shown once per turn, whether the CLI's own step for
   *  it came before or comes after; placed after what the CLI wrote. */
  note(kind: string, level: NoteLevel, text: string, interruptedByUser = false): void {
    this.drain()
    const uuid = hash('sha256', `${this.nativeId}:note:${kind}:${this.cursor.input}`)
    if (!this.claimTurnNote(level, interruptedByUser)) return
    const entry = this.noteEntry(uuid, text, level, interruptedByUser)
    this.cursor.parent = uuid
    this.append(entry)
  }

  /** False when the turn already shows this kind of note. */
  protected claimTurnNote(level: NoteLevel, interrupted: boolean): boolean {
    const key = interrupted ? 'turnInterrupted' : level === 'error' ? 'turnError' : null
    if (!key) return true
    if (this.cursor[key]) return false
    this.cursor[key] = true
    return true
  }

  protected noteEntry(uuid: string, text: string, level: NoteLevel, interruptedByUser: boolean, step?: StepRow) {
    return {
      type: 'system',
      uuid,
      parentUuid: this.cursor.parent,
      sessionId: this.nativeId,
      engine: 'antigravity',
      timestamp: typeof step?.created_at === 'string' ? step.created_at : new Date().toISOString(),
      ...(typeof step?.model === 'string' && step.model ? { model: step.model } : {}),
      ...noteRowFields(level, text),
      ...(interruptedByUser ? { interruptedByUser } : {}),
    } satisfies AntigravityEntry
  }

  childStopped(id: string, status: 'completed' | 'failed' | 'stopped'): void {
    this.drain()
    finishImage(this.cursor, id)
    this.observe('child-stop', { type: 'system', subtype: 'task_notification', task_id: id, status })
  }

  thinkingDisplay(expanded: boolean): void {
    if (this.cursor.thinkingExpanded === expanded) return
    this.drain()
    this.cursor.thinkingExpanded = expanded
    this.observe('thinking', {
      type: 'system',
      subtype: 'engine_thinking_display',
      thinkingExpanded: expanded,
    })
  }

  title(title: string): void {
    if (!title || this.cursor.title === title) return
    this.drain()
    this.cursor.title = title
    this.observe('title', { type: 'ai-title', aiTitle: title })
  }

  customTitle(title: string): void {
    if (!title) return
    this.drain()
    this.observe('custom-title', { type: 'custom-title', customTitle: title })
  }

  /** Preserve native observations; all consumers fold the same conversation
   * maximum. A transient lower reading cannot reset a conversation's total. */
  cost(totalUsd: number, estimated: boolean): void {
    if (!Number.isFinite(totalUsd) || totalUsd < 0) return
    this.drain()
    if (this.cursor.costUsd === totalUsd && this.cursor.costInput === this.cursor.input) return
    this.cursor.costUsd = totalUsd
    this.cursor.costInput = this.cursor.input
    const fields = { type: 'system' as const, subtype: ENGINE_COST_SUBTYPE, costUsd: totalUsd, costMode: 'cumulative' }
    this.observe('cost', estimated ? { ...fields, estimated } : fields, `:${totalUsd}`)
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
    const fields = { type: 'system' as const, subtype: ENGINE_CONTEXT_SUBTYPE, contextTokens: tokens }
    const counted = window !== null && Number.isSafeInteger(window) && window > 0
    this.observe('context', counted ? { ...fields, contextWindow: window } : fields, `:${tokens}`)
  }
}

/** Append a Bridge-owned switch marker to a stopped Antigravity projection and
 *  advance its cursor atomically so the next start does not truncate it away. */
export function appendAntigravityTranscriptMarker(output: string, marker: SwitchMarkerEntry): () => void {
  const cursorFile = `${output}.cursor`
  if (!present(output) || !present(cursorFile)) return () => {}
  const prevCursorRaw = fs.readFileSync(cursorFile, 'utf8')
  const cursor = checkedCursor(JSON.parse(prevCursorRaw))
  const prevOutput = cursor.output
  const entry = { ...marker, parentUuid: cursor.parent }
  const encoded = `${JSON.stringify(entry)}\n`
  fs.appendFileSync(output, encoded, { mode: 0o600 })
  cursor.output += Buffer.byteLength(encoded)
  cursor.parent = entry.uuid
  replaceFile(cursorFile, JSON.stringify(cursor))
  return () => {
    try {
      fs.truncateSync(output, prevOutput)
      replaceFile(cursorFile, prevCursorRaw)
    } catch {
      /* best effort */
    }
  }
}
