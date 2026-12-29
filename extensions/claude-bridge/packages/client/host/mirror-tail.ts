import { transcriptStorage, utf8Text } from './transcript-storage.js'

type Filter = (row: { type?: unknown }) => boolean
type Scan = { limit: number; keep: Filter; rows: Promise<unknown[]> }

// Chat, agents and tools can request the same initial paint concurrently.
// Only share read-only projections. Raw history callers get independent rows.
const pending = new Map<string, Scan>()

export function invalidateTail(file: string): void {
  pending.delete(file)
}

export function readMirrorTail(file: string, limit: number, writing: boolean, keep?: Filter): Promise<unknown[]> {
  if (!keep || writing) return scan(file, limit, keep)
  const current = pending.get(file)
  if (current && current.limit === limit && current.keep === keep) return current.rows
  const rows = scan(file, limit, keep).finally(() => {
    if (pending.get(file)?.rows === rows) pending.delete(file)
  })
  pending.set(file, { limit, keep, rows })
  return rows
}

/** Scan backwards within a bounded byte window and return the newest
 *  matching rows in file order. A full 85 MB transcript took 509 ms to
 *  parse. Return fewer rows when the window cannot fill the request. */
async function scan(file: string, maxRecords: number, keep?: Filter): Promise<unknown[]> {
  if (!Number.isSafeInteger(maxRecords) || maxRecords <= 0) return []
  let start: number
  let text: string
  try {
    const fh = await transcriptStorage().open(file)
    try {
      const { size } = await fh.stat()
      if (!size) return []
      const window = Math.min(size, Math.max(256 * 1024, maxRecords * 4096))
      start = size - window
      const buf = new Uint8Array(window)
      const { bytesRead } = await fh.read(buf, 0, window, start)
      text = utf8Text(buf, 0, bytesRead)
    } finally { await fh.close() }
  } catch {
    return []
  }
  const lines = text.split('\n')
  if (start > 0 && lines.length) lines.shift() // drop the partial leading line
  const recs: unknown[] = []
  for (let i = lines.length - 1; i >= 0 && recs.length < maxRecords; i--) {
    if (!lines[i]) continue
    let row
    try { row = JSON.parse(lines[i]!) } catch { continue } // torn line
    if (!keep || keep(row)) recs.push(row)
  }
  return recs.reverse()
}

const BLOCK = 1024 * 1024
/** The clock of the machine that stamped the rows may run behind this host's. */
const CLOCK_MARGIN_MS = 60 * 60 * 1000
/** Rows of the other types are not parsed: they never say what became of a message. */
const SPOKEN = /"type":"(?:user|system|attachment)"/

type Row = { type?: unknown; timestamp?: unknown }

/** The rows `keep` takes, back to the first one older than `since` (however many
 *  and however large the rows after it are), and before them the oldest row
 *  reached, in file order. Read in blocks: only what is kept stays in memory. */
export async function readMirrorSince(file: string, since: number, keep: Filter): Promise<unknown[]> {
  let fh
  try { fh = await transcriptStorage().open(file) } catch { return [] }
  try {
    const kept: unknown[] = []
    let oldest: Row | undefined
    let { size: end } = await fh.stat()
    let rest = new Uint8Array(0) // the end of the line the block before cuts
    while (end > 0) {
      const start = Math.max(0, end - BLOCK)
      const bytes = new Uint8Array(end - start + rest.length)
      const { bytesRead } = await fh.read(bytes, 0, end - start, start)
      if (bytesRead < end - start) throw new Error('The transcript copy became shorter while it was read')
      bytes.set(rest, end - start)
      end = start
      const cut = start > 0 ? bytes.indexOf(10) + 1 || bytes.length : 0
      rest = bytes.slice(0, cut)
      const lines = utf8Text(bytes, cut).split('\n')
      let first: Row | undefined
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i] || (i > 0 && !SPOKEN.test(lines[i]!))) continue
        let row: Row
        try { row = JSON.parse(lines[i]!) as Row } catch { continue } // torn line
        if (keep(row)) kept.push(row)
        if (typeof row.timestamp === 'string') first = row
      }
      oldest = first ?? oldest
      if (first && Date.parse(first.timestamp as string) < since - CLOCK_MARGIN_MS) break
    }
    if (oldest && kept.at(-1) !== oldest) kept.push(oldest)
    return kept.reverse()
  } finally { await fh.close() }
}
