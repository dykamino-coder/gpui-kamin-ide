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
