// The single normalized transcript of a conversation that spans engines (manifest.ts):
// an ordinary Bridge transcript file, so the client's replay, paging and local mirror
// work on it unchanged. Entries keep their uuids. A segment's first entry (and any entry
// whose parent the log does not hold) is re-parented onto the log's last entry: the client
// walks one chain back from the newest entry; a segment on its own chain would vanish.

import { fileSize } from '../utils/file-state'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { noteAppended } from '../engine/transcript-digest'
import { warnLog } from '../logging'
import { LogBatch } from './log-batch'
import { LogIndex } from './log-index'
import { cutTornTail, lastUuidIn, readLogEntries, type LogItem } from './log-read'
import type { ConversationSegment } from './manifest'
import { uncovered } from './recovered-answer'
import { SharedWhileHeld } from './shared-while-held'
import { buildSwitchEntry } from './switch-record'

// One writer per log file: the leaving segment's last copy can still run while
// the joining segment's copy starts (session-core stops the leaving engine in
// parallel with the start), so both must append through the same chain state.
// The writer is shared only while something holds it; its index is then closed.
const writers = new SharedWhileHeld<UnifiedLog>()
const collected = new FinalizationRegistry<LogIndex>((index) => index.close())

export class UnifiedLog {
  private last: string | null
  private segmentStart: number
  /** Which rows the log holds: an entry copied again (a pump position saved
   *  late before a crash, a compaction successor that repeats its history) is
   *  not appended twice. */
  private readonly index: LogIndex

  constructor(readonly file: string) {
    const { last, size } = cutTornTail(file)
    this.last = last
    this.segmentStart = size
    this.index = new LogIndex(file)
    collected.register(this, this.index)
  }
  /** The shared writer of `file` (see `writers`). */
  static of(file: string): UnifiedLog {
    const key = path.resolve(file)
    let log = writers.get(key)
    if (!log) writers.set(key, (log = new UnifiedLog(file)))
    return log
  }

  static invalidate(file: string): void {
    const key = path.resolve(file)
    const index = writers.get(key)?.index ?? new LogIndex(file)
    index.remove()
    writers.delete(key)
  }

  /** Remove a directory of staged logs with their open indexes. */
  static removeDirectory(dir: string): void {
    LogIndex.closeAll(path.resolve(dir) + path.sep)
    fs.rmSync(dir, { recursive: true, force: true })
  }
  /** The writer of `file`, once it can answer without a long read of the log. */
  static async ready(file: string): Promise<UnifiedLog> {
    const log = UnifiedLog.of(file)
    await log.index.prepare()
    return log
  }

  /** Tests: forget shared writers. */
  static resetForTests(): void {
    writers.clear()
    LogIndex.closeAll()
  }

  /** Writers something still holds. */
  static liveWriters(): number {
    return writers.live()
  }

  /** Byte length of a log, without building its writer. */
  static sizeOf(file: string): number {
    return fileSize(file)
  }

  /** Byte length of the log: where the next entry starts. */
  size(): number {
    return UnifiedLog.sizeOf(this.file)
  }

  /** Whether the log already stores a row with this UUID. */
  has(uuid: string): boolean {
    return this.rowPositions()(uuid) !== undefined
  }

  /** A batch of lookups against the same journal tail. */
  rowPositions(): (uuid: string) => number | undefined {
    this.index.catchUp()
    return (uuid) => this.index.offsetOf(uuid)
  }

  /** Whether `has` and `append` answer without a long read of the log. When
   *  not, the reading starts here and goes on between other work. */
  get ready(): boolean {
    return !this.later(() => {})
  }

  /** True: the log has to be read first, and `work` runs after that. */
  later(work: () => void): boolean {
    if (this.index.ready) return false
    const failed = (error: unknown) => warnLog('Conversation: log index not built', { error: String(error) })
    void this.index.prepare().then(work).catch(failed)
    return true
  }

  /** A new segment starts: its entries chain onto what the log holds now. */
  beginSegment(): void {
    this.segmentStart = this.size()
  }

  /** Recovery has Bridge's session ID. Only a canonical receipt from the
   * target native store proves that a shown range is already there. Read the
   * indexed rows of that provider message, never the preceding transcript. */
  missingFrom(items: readonly LogItem[], owns: (entry: JsonlEntry) => boolean): LogItem[] {
    return items.flatMap((item) => {
      const origin = item.entry.bridgeRecovery?.origin
      if (!origin) return [item]
      let covered = 0
      this.index.catchUp()
      for (const range of this.index.rowsOf(origin.messageId)) {
        for (const { entry } of readLogEntries(this.file, range.offset, range.end)) {
          if (!entry.bridgeRecovery && owns(entry)) covered = Math.max(covered, entry.bridgeRecoveryMatched ?? 0)
        }
      }
      return uncovered(item, covered)
    })
  }

  /** Undo an unpublished switch marker if persisting its manifest failed.
   * Keep this shared writer alive: a source pump may still hold it. */
  rollback(size: number): void {
    const parent = lastUuidIn(this.file, size)
    fs.truncateSync(this.file, size)
    this.last = parent
    this.segmentStart = size
    this.index.cut(size)
  }

  /** `fresh`: rows made for this call, which the log cannot hold yet. They
   *  need no lookup, so they do not wait for the index of a long log. */
  append(entries: readonly JsonlEntry[], fresh = false): void {
    if (entries.length === 0) return
    const lookup = !fresh && entries.some((e) => e.uuid || e.message?.id)
    if (lookup) this.index.catchUp()
    const { file, index, segmentStart, last } = this
    const size = this.size()
    const batch = new LogBatch({ file, index, size, segmentStart, last }, lookup)
    for (const entry of entries) batch.add(entry)
    const { lines, rows, recovered } = batch
    if (lines.length === 0) return
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.appendFileSync(file, lines.join('\n') + '\n')
    } catch (error) {
      // An unwritten row is not stored: a retry of the same UUID writes it.
      try {
        if (fs.existsSync(file)) fs.truncateSync(file, size)
      } catch {
        /* the next reader cuts a torn tail */
      }
      throw error
    }
    this.last = batch.last
    index.appended(size, { rows, recovered, lastLine: Buffer.from(lines.at(-1)! + '\n') })
    noteAppended(file)
  }

  /** "→ GPT-6.1-Sol": where the conversation moved to another engine or model. */
  appendSwitchMarker(
    to: {
      engine: AgentEngineId
      model: string | null
      label: string
      fromEngine?: AgentEngineId
      fromModel?: string | null
      uuid?: string
      timestamp?: string
    },
    sessionId: string,
    prepare?: (entry: JsonlEntry) => void,
  ): JsonlEntry {
    const marker = buildSwitchEntry({
      ...(to.fromEngine ? { from: { engine: to.fromEngine, model: to.fromModel ?? null } } : {}),
      to: { engine: to.engine, model: to.model, label: to.label },
      sessionId,
      parentUuid: this.last,
      ...(to.uuid ? { uuid: to.uuid } : {}),
      ...(to.timestamp ? { timestamp: to.timestamp } : {}),
    })
    prepare?.(marker)
    this.beginSegment()
    this.append([marker], true)
    return marker
  }

  /** The receipt of what an engine's new session was given of the history. */
  appendHistoryBoundary(
    segment: Pick<ConversationSegment, 'settingsDir' | 'contextFrom' | 'startedAt' | 'historyBoundary'>,
    sessionId: string,
    fresh = false,
  ): void {
    const row = {
      type: 'system',
      subtype: 'history_boundary',
      uuid: `history-boundary:${segment.settingsDir}:${segment.contextFrom}`,
      sessionId,
      timestamp: segment.startedAt,
      content: segment.historyBoundary,
    }
    this.append([row as never], fresh)
  }
}
