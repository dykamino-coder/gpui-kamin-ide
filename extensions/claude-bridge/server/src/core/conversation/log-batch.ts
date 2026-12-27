import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { LogIndex } from './log-index'
import type { AppendedRow, Recovered } from './log-lines'
import { offChain, readLogEntries } from './log-read'
import { newlyRecovered, textOf, withoutRecovered } from './recovered-answer'

type Entry = JsonlEntry & { uuid?: string; parentUuid?: string | null; subtype?: string }

/** The log as it is before the batch. */
export interface BatchTarget {
  file: string
  index: LogIndex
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
  private readonly added = new Set<string>()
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
      this.added.add(uuid)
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

  // A rewind can return to an answer before the last switch. Native
  // transfers can spell that answer's ID as a UUID. Resolve the copy to
  // its source. Even a parent not in this window is still a named link.
  private parent(id?: string | null): string | null {
    if (!id) return this.last
    if (this.added.has(id) || !this.lookup) return id
    return this.log.index.sourceOf(id) ?? id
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
