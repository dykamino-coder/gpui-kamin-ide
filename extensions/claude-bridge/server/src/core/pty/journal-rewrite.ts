// Rewriting a transcript as large as the chat: rows are read and written in
// pieces, so the server keeps answering and holds none of it in memory.
import fsp from 'node:fs/promises'
import { readJsonlLines } from './jsonl-lines'

const PIECE_BYTES = 1024 * 1024

export interface JournalRange {
  /** Byte offset where the row starts. */
  start: number
  /** Byte offset just past its line end. */
  end: number
}

/** The rows of a transcript with their places; a torn row has no fields. */
export async function* journalRows<Row extends object>(
  file: string,
  until?: number,
): AsyncGenerator<JournalRange & { text: string; row: Partial<Row> }> {
  for await (const { text, start, end } of readJsonlLines(file, { end: until })) {
    let row: Partial<Row> = {}
    try {
      row = (JSON.parse(text) as Partial<Row> | null) ?? {}
    } catch {
      /* torn line */
    }
    yield { text, start, end, row }
  }
}

/** Writes `ranges` of `from` into a new file and returns its size. */
export async function copyRanges(from: string, to: string, ranges: readonly JournalRange[]): Promise<number> {
  const source = await fsp.open(from, 'r')
  try {
    const target = await fsp.open(to, 'w', 0o600)
    try {
      const piece = Buffer.allocUnsafe(PIECE_BYTES)
      let size = 0
      for (const range of ranges) {
        let last = 0
        for (let at = range.start; at < range.end;) {
          const { bytesRead } = await source.read(piece, 0, Math.min(piece.length, range.end - at), at)
          if (!bytesRead) throw new Error('The transcript became shorter while it was read.')
          await target.writeFile(piece.subarray(0, bytesRead))
          at += bytesRead
          size += bytesRead
          last = piece[bytesRead - 1]!
        }
        // Only the last row of a file can lack its line end.
        if (range.end > range.start && last !== 10) {
          await target.writeFile('\n')
          size++
        }
      }
      return size
    } finally {
      await target.close()
    }
  } finally {
    await source.close()
  }
}

/** Writes each row of `from` through `change` into `to`, which appears whole
 *  or not at all. A missing `from` gives an empty `to`. */
export async function mapJournal<Row extends object>(
  from: string,
  to: string,
  change: (row: Partial<Row>, offset: number) => Partial<Row>,
  until?: number,
): Promise<void> {
  const temp = `${to}.tmp`
  try {
    const target = await fsp.open(temp, 'w', 0o600)
    try {
      let piece: string[] = []
      let length = 0
      const flush = async () => {
        await target.writeFile(piece.join(''))
        piece = []
        length = 0
      }
      try {
        let copied = 0
        for await (const { text, row, start, end } of journalRows<Row>(from, until)) {
          copied = end
          const changed = change(row, start)
          const line = `${changed === row ? text : JSON.stringify(changed)}\n`
          piece.push(line)
          length += line.length
          if (length >= PIECE_BYTES) await flush()
        }
        if (until !== undefined && copied !== until) throw new Error('The source journal changed during the fork')
      } catch (error) {
        if (until !== undefined || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      await flush()
    } finally {
      await target.close()
    }
    await fsp.rename(temp, to)
  } catch (error) {
    await fsp.rm(temp, { force: true })
    throw error
  }
}
