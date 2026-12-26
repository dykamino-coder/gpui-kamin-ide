import { messageFilePrompt } from '@kamin/bridge-submissions'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import {
  formatSwitchCompact,
  isSwitchEntry,
  updateTrackedAgent,
  type AgentIdentity,
} from '../conversation/switch-record'
import { compactionSummary, HiddenCompactions, type CompactionPlace } from '../conversation/compaction-notice'
import { appendPiece, bytes, requestLine, retainTail, turnBytes, type KeptTurn } from './handoff-turn'
import { entryPieces } from './transcript-pieces'

/**
 * Everything the block needs from a conversation of any length, collected one
 * entry at a time: the newest turns (as many as can appear verbatim, plus the
 * one before them), the earlier user requests as far as their list can reach,
 * and counts. Memory stays near the budget whatever the transcript size; the
 * result is the one a build from the list of all turns would give.
 *
 * The state is plain data (`snapshot`/`restore`): the conversation digest
 * (transcript-digest.ts) keeps it next to the log, so a switch reads only what
 * was appended since.
 */
export interface DigestState {
  budget: number
  total: number
  users: number
  doneBytes: number
  keptDone: number
  kept: KeptTurn[]
  requests: Array<{ index: number; line: string }>
  requestBytes: number
  switches?: Array<{ index: number; line: string; uuid?: string | null }>
  /** The last compaction's note with its summary. */
  compaction?: { index: number; text: string } | null
  /** Compactions after it that left no summary. */
  hidden?: CompactionPlace[]
  tracked?: AgentIdentity | null
  hasMessageFile?: boolean
  toolNames: Array<[string, string]>
  firstTs: string | null
  droppedTs: string | null
}

/** Tool call ids remembered for naming their results. A result names a call
 *  made shortly before it; the cap keeps the state small for any length. */
const TOOL_NAMES_CAP = 4096

export class TurnDigest {
  total = 0
  users = 0
  /** Sum of turnBytes of completed turns. */
  private doneBytes = 0
  /** Sum of sizes of the completed turns in `kept`. */
  private keptDone = 0
  kept: KeptTurn[] = []
  /** "- <request>" lines of the first user turns, while their list can use them. */
  requests: Array<{ index: number; line: string }> = []
  private requestBytes = 0
  /** Compact summary lines of every engine/model switch, kept across budget trims. */
  switches: Array<{ index: number; line: string; uuid?: string | null }> = []
  compaction: { index: number; text: string } | null = null
  hidden = new HiddenCompactions()
  private tracked: AgentIdentity | null = null
  // Older checkpoints cannot rule out file-backed messages.
  hasMessageFile: boolean | undefined = false
  private toolNames = new Map<string, string>()
  /** Timestamps of the first turn and of the last turn dropped from `kept`. */
  firstTs: string | null = null
  droppedTs: string | null = null

  constructor(readonly budget: number) {}

  snapshot(): DigestState {
    return {
      budget: this.budget,
      total: this.total,
      users: this.users,
      doneBytes: this.doneBytes,
      keptDone: this.keptDone,
      kept: this.kept.map((t) => ({ ...t })),
      requests: this.requests.slice(),
      requestBytes: this.requestBytes,
      switches: this.switches.slice(),
      compaction: this.compaction,
      hidden: this.hidden.snapshot(),
      hasMessageFile: this.hasMessageFile,
      tracked: this.tracked ? { ...this.tracked } : null,
      toolNames: [...this.toolNames],
      firstTs: this.firstTs,
      droppedTs: this.droppedTs,
    }
  }

  static restore(s: DigestState): TurnDigest {
    const d = new TurnDigest(s.budget)
    d.total = s.total
    d.users = s.users
    d.doneBytes = s.doneBytes
    d.keptDone = s.keptDone
    d.kept = s.kept.map((t) => ({ ...t }))
    for (const turn of d.kept) retainTail(turn, s.budget)
    d.requests = s.requests.slice()
    d.requestBytes = s.requestBytes
    d.switches = (s.switches ?? []).slice()
    d.compaction = s.compaction ?? null
    d.hidden = new HiddenCompactions(s.hidden)
    d.hasMessageFile = s.hasMessageFile
    d.tracked = s.tracked ? { ...s.tracked } : null
    d.toolNames = new Map(s.toolNames)
    d.firstTs = s.firstTs
    d.droppedTs = s.droppedTs
    return d
  }

  clone(): TurnDigest {
    return TurnDigest.restore(this.snapshot())
  }

  /** Timestamp of turn `index` when the digest still knows it. */
  tsOf(index: number): string | null {
    if (index === 0) return this.firstTs
    const first = this.kept[0]
    if (!first || index < first.index - 1) return null
    if (index === first.index - 1) return this.droppedTs
    return this.kept[index - first.index]?.ts ?? null
  }

  /** Feed one entry; `line` is its line in the log. */
  add(e: JsonlEntry, line = 0): void {
    if (this.hasMessageFile === false && messageFilePrompt(e)) this.hasMessageFile = true
    const pieces = entryPieces(e, this.toolNames, this.tracked)
    while (this.toolNames.size > TOOL_NAMES_CAP) this.toolNames.delete(this.toolNames.keys().next().value!)
    const isSwitch = isSwitchEntry(e)
    for (const piece of pieces) {
      const t = piece.text.trim()
      if (!t) continue
      const last = this.kept[this.kept.length - 1]
      if (
        last &&
        last.size === null &&
        piece.role !== 'system' &&
        last.role === piece.role &&
        last.author === piece.author
      ) {
        appendPiece(last, t, this.budget)
        continue
      }
      if (last) this.complete(last)
      const ts = typeof e.timestamp === 'string' ? e.timestamp : null
      if (this.total === 0) this.firstTs = ts
      const uuid = typeof (e as { uuid?: unknown }).uuid === 'string' ? (e as { uuid: string }).uuid : null
      const index = this.total++
      if (isSwitch) {
        this.switches.push({ index, line: `- ${formatSwitchCompact(e, this.tracked)}`, uuid })
      }
      if (compactionSummary(e)) this.compaction = { index, text: t }
      const next: KeptTurn = {
        role: piece.role,
        text: t,
        ...(piece.author ? { author: piece.author } : {}),
        index,
        line,
        uuid,
        ts,
        size: null,
        running: 0,
      }
      next.running = turnBytes(next)
      retainTail(next, this.budget)
      this.kept.push(next)
      if (piece.role === 'user') this.users++
      this.trim()
    }
    this.hidden.read(e, this.tracked, Math.max(0, this.total - 1)) // It belongs to the turn it came in.
    this.tracked = updateTrackedAgent(this.tracked, e)
  }

  private complete(t: KeptTurn): void {
    if (t.size !== null) return
    t.size = t.running
    this.doneBytes += t.size
    this.keptDone += t.size
    if (t.role === 'user' && this.requestBytes <= this.budget) {
      const line = requestLine(t)
      this.requests.push({ index: t.index, line })
      this.requestBytes += bytes(line) + 1
    }
  }

  /** Drop the oldest kept turn while the newer ones alone exceed the budget:
   *  they are all the verbatim part can hold, and the dropped turn could at
   *  most have been the one before them, which is kept. */
  private trim(): void {
    const open = this.kept[this.kept.length - 1]
    const growing = open && open.size === null ? open.running : 0
    while (this.kept.length > 1 && this.keptDone + growing - this.kept[0]!.size! > this.budget) {
      const dropped = this.kept.shift()!
      this.keptDone -= dropped.size!
      this.droppedTs = dropped.ts
    }
  }

  finish(): this {
    const last = this.kept[this.kept.length - 1]
    if (last) this.complete(last)
    this.trim()
    return this
  }

  /** Rendered size of the whole conversation (renderTurns of every turn). */
  fullBytes(): number {
    return this.total === 0 ? 0 : this.doneBytes - 2
  }
}
