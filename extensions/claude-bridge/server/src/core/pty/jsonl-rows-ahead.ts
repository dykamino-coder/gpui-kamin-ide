import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { Tagged } from './jsonl-replay'
import { TranscriptTail } from './jsonl-tail'

/** Reads on past a batch that waits for its client, for the server's own use.
 *  The queue sends the next message only once it has seen the row of the last
 *  one. With no client attached the first batch waited, and every row behind it
 *  with it: the messages after that stayed in the queue until a client came. */
export class RowsAhead {
  private tail: TranscriptTail | null = null
  private generation = -1
  private offset = 0
  private reading = false

  constructor(
    private readonly batchBytes: number,
    private readonly rows: (entries: JsonlEntry[]) => void,
    /** A pass begun then found nothing more in the file. */
    private readonly atEnd: (startedAt: number) => void,
  ) {}

  /** These records are handed over already. Another generation reads the file anew. */
  passed(generation: number, entries: readonly JsonlEntry[]): void {
    if (generation !== this.generation) this.offset = 0
    this.generation = generation
    this.offset = Math.max(this.offset, (entries.at(-1) as Tagged | undefined)?._posEnd ?? 0)
  }

  /** One pass over what the file holds past the waiting batch. */
  async read(filePath: string | null, live: () => boolean): Promise<void> {
    if (this.reading || !filePath || !this.offset) return
    this.reading = true
    const { generation, offset } = this
    const startedAt = Date.now()
    try {
      if (this.tail?.filePath !== filePath) {
        this.close()
        this.tail = new TranscriptTail(filePath, this.batchBytes)
      }
      const pass = await this.tail!.read(offset)
      if (!live() || generation !== this.generation) return
      this.offset = Math.max(this.offset, pass.endPos)
      if (pass.entries.length) this.rows(pass.entries)
      else if (pass.stat?.size === offset) this.atEnd(startedAt)
    } catch {
      this.close() // the file is away for a moment: the next pass opens it again
    } finally {
      this.reading = false
    }
  }

  close(): void {
    this.tail?.close()
    this.tail = null
  }
}
