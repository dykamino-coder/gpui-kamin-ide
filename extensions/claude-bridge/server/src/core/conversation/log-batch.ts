import { rewoundFrom } from '@kamin/bridge-client/transcript'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { warnLog } from '../logging'
import { recordUuid } from './record-uuid'
import type { ParentLookup } from './pump-parents'
import type { LogIndex } from './log-index'
import type { AppendedRow, Recovered } from './log-lines'
import { offChain, readLogEntries } from './log-read'
import { newlyRecovered, textOf, withoutRecovered } from './recovered-answer'

const warned = new WeakSet<LogIndex>()

type Entry = JsonlEntry & { uuid?: string; parentUuid?: string | null; subtype?: string }

/** The log as it is before the batch. */
export interface BatchTarget {
  file: string
  index: LogIndex
  native?: ParentLookup
  joinFor?: (key: string) => string | undefined
  size: number
  /** The row the next one hangs on. */
  last: string | null
}

/** The rows of one append, made ready before any of them is written. */
export class LogBatch {
  readonly lines: string[] = []
  readonly rows: AppendedRow[] = []
  readonly recovered = new Map<string, Recovered>()
  /** The row the next batch hangs on. */
  last: string | null
  private readonly added = new Map<string, string>()
  /** Answers by message id: until the write these rows are read from here. */
  private readonly answers = new Map<string, JsonlEntry[]>()

  /** `lookup` false: the log cannot hold these rows yet, so none is looked up. */
  constructor(
    private readonly log: BatchTarget,
    private readonly lookup: boolean,
  ) {
    this.last = log.last
  }

  /** Nothing is added for a row the log or the batch already holds. */
  add(source: JsonlEntry): void {
    const uuid = source.uuid
    if (uuid && (this.added.has(uuid) || this.stored(uuid) !== undefined)) return
    const row = this.once({ ...(source as Entry) })
    if (!row) return
    if (typeof uuid === 'string' && uuid) {
      if (!row.isSidechain && row.subtype !== 'compact_boundary') row.parentUuid = this.parent(row.parentUuid)
      const from = rewoundFrom(row)
      if (from !== undefined) row.pluginRow = { ...row.pluginRow, data: { from: this.known(from) ?? from } }
      this.added.set(uuid, uuid)
      const projected = recordUuid(uuid)
      if (projected !== uuid) this.added.set(projected, uuid)
      const fork = (row as { bridgeForkUuid?: string }).bridgeForkUuid
      if (fork) this.added.set(fork, uuid)
      if (!offChain(row)) this.last = uuid
    }
    const id = row.message?.id
    if (row.type === 'assistant' && id) this.answers.set(id, [...(this.answers.get(id) ?? []), row])
    const line = JSON.stringify(row)
    const offset = this.rows.at(-1)?.end ?? this.log.size
    this.lines.push(line)
    this.rows.push({ entry: row, offset, end: offset + Buffer.byteLength(line) + 1 })
  }

  private stored(uuid: string): number | undefined {
    return this.lookup ? this.log.index.offsetOf(uuid) : undefined
  }

  /** The row's name in the log. A skipped row can lead to the same point. A fork can rename it. */
  private readonly known = (key: string): string | undefined =>
    this.added.get(key) ?? this.log.index.sourceOf(this.log.joinFor?.(key) ?? key)

  // Resolve renamed copies before walking native links omitted by the pump.
  // A dangling parent would hide every earlier rewind from the branch walk.
  private parent(id?: string | null): string | null {
    if (typeof id !== 'string' || !id) return this.last
    if (!this.lookup || id === this.last) return id
    const { index, native } = this.log
    const found = this.known(id) ?? native?.(id, this.known)
    if (found) return found
    if (!warned.has(index)) {
      warned.add(index)
      warnLog('Conversation copy could not resolve a native parent. Continuing from the shared tail.')
    }
    return this.last
  }

  /** The row with the text of a recovered answer in it only once. */
  private once(row: Entry): Entry | undefined {
    const id = row.message?.id
    if (!id) return row
    const known = this.recovered.get(id) ?? (this.lookup ? this.log.index.recovered(id) : undefined)
    if (!row.bridgeRecovery && !known) return row
    const next = row.bridgeRecovery
      ? newlyRecovered(row, id, this.textOfAnswer(id), known)
      : withoutRecovered(row, known!)
    if (next.state !== known) this.recovered.set(id, next.state)
    return next.row
  }

  private textOfAnswer(id: string): string {
    const { file, index } = this.log
    const stored = index.rowsOf(id).flatMap(({ offset, end }) => readLogEntries(file, offset, end))
    return [...stored.map(({ entry }) => entry), ...(this.answers.get(id) ?? [])].map(textOf).join('')
  }
}
