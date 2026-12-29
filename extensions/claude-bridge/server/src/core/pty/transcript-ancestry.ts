// Which transcript continues which: read from the parent links the CLI writes
// into its records, never from file names or times.
import { absent } from '../utils/file-state'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'

/** One link of a transcript's ancestry: a top-level chat row and its parent
 *  (a compact boundary links to the conversation it summarises). */
interface AncestryRow {
  uuid: string
  parent: string | null
}

const ANCESTRY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Bytes read per step from the end of a transcript. */
const ANCESTRY_WINDOW_BYTES = 4 * 1024 * 1024
/** A parent the CLI wrote up to this many rows after its child is still found. */
const ANCESTRY_REORDER_ROWS = 256
/** A candidate read this far back without a proof is not taken as a continuation. */
const ANCESTRY_MAX_BYTES = 512 * 1024 * 1024
/** Proofs remembered per (file, size, mtime, tip): a resume asks again soon. */
const ANCESTRY_PROOFS_KEPT = 64

/** What the ancestry proof read and parsed (tests and diagnostics). */
export const ancestryProofCounters = { bytesRead: 0, rowsParsed: 0 }

function ancestryRow(text: string): AncestryRow | null {
  ancestryProofCounters.rowsParsed++
  try {
    const row = JSON.parse(text)
    const compact = row.type === 'system' && row.subtype === 'compact_boundary'
    if (row.isSidechain || (!compact && row.type !== 'user' && row.type !== 'assistant')) return null
    if (typeof row.uuid !== 'string' || !ANCESTRY_UUID.test(row.uuid)) return null
    const parent = compact ? (row.logicalParentUuid ?? row.parentUuid) : row.parentUuid
    return { uuid: row.uuid, parent: typeof parent === 'string' && ANCESTRY_UUID.test(parent) ? parent : null }
  } catch {
    return null // A torn or invalid record proves no parent link.
  }
}

/** Whether `file` holds the bytes of `text` anywhere, read in bounded windows
 *  without parsing a record. Every link the proof follows is a UUID value the
 *  CLI wrote into the file (JSON.stringify keeps it verbatim), so a file that
 *  never names the requested tip cannot descend from it. */
async function mentions(file: string, text: string): Promise<boolean> {
  const needle = Buffer.from(text)
  const fd = await fsp.open(file, 'r')
  try {
    const size = (await fd.stat()).size
    const buf = Buffer.allocUnsafe(Math.max(needle.length, Math.min(ANCESTRY_WINDOW_BYTES, size)))
    let end = size
    while (end > 0 && size - end < ANCESTRY_MAX_BYTES) {
      const start = Math.max(0, end - buf.length)
      const { bytesRead } = await fd.read(buf, 0, end - start, start)
      ancestryProofCounters.bytesRead += bytesRead
      if (buf.subarray(0, bytesRead).includes(needle)) return true
      if (start === 0 || bytesRead < end - start) return false
      // Windows overlap by the needle so a match across their edge is seen.
      end = start + needle.length - 1
    }
    return false
  } finally {
    await fd.close()
  }
}

/** The transcript's ancestry rows from its end towards its start, one bounded
 *  window at a time: memory is one window, however long the transcript. */
async function* ancestryFromEnd(file: string): AsyncGenerator<AncestryRow> {
  const fd = await fsp.open(file, 'r')
  try {
    const size = (await fd.stat()).size
    const buf = Buffer.allocUnsafe(Math.max(1, Math.min(ANCESTRY_WINDOW_BYTES, size)))
    let end = size
    while (end > 0 && size - end < ANCESTRY_MAX_BYTES) {
      const start = Math.max(0, end - ANCESTRY_WINDOW_BYTES)
      const { bytesRead } = await fd.read(buf, 0, end - start, start)
      ancestryProofCounters.bytesRead += bytesRead
      if (bytesRead < end - start) return
      const win = buf.subarray(0, bytesRead)
      // The window can start inside a record: the next window ends after it.
      const cut = start > 0 ? win.indexOf(0x0a) + 1 : 0
      if (start > 0 && cut === 0) {
        end = start // A record longer than a window proves nothing and is stepped over.
        continue
      }
      // A last line without its LF (end of file) is torn: it proves nothing.
      let next = win[bytesRead - 1] === 0x0a ? bytesRead : win.lastIndexOf(0x0a, bytesRead - 1) + 1
      const rows: AncestryRow[] = []
      while (next > cut) {
        const lf = next - 1
        const lineStart = lf > cut ? Math.max(cut, win.lastIndexOf(0x0a, lf - 1) + 1) : cut
        if (lineStart < lf) {
          const row = ancestryRow(win.toString('utf8', lineStart, lf))
          if (row) rows.push(row)
        }
        next = lineStart
      }
      for (const row of rows) yield row
      end = start > 0 ? start + cut : 0
    }
  } finally {
    await fd.close()
  }
}

/** The transcript's last ancestry row: the tip of its active branch. */
export async function lastAncestryRow(file: string): Promise<AncestryRow | null> {
  for await (const row of ancestryFromEnd(file)) return row
  return null
}

const proofs = new Map<string, boolean>()

/** Whether the active branch of `file` (from its last row back through its
 *  parents and compact boundaries) passes through `tip`. Parents precede their
 *  children in the file, so one pass from the end follows the branch; a parent
 *  written shortly after its child is kept from the rows already passed. The
 *  read stops at the proof, at the branch's root, or after ANCESTRY_MAX_BYTES.
 *  A file that never names the tip is refused after a byte search, without
 *  parsing; an unchanged file (size, mtime) is not read again for the same tip. */
export async function descendsFrom(file: string, tip: string): Promise<boolean> {
  const stat = await fsp.stat(file)
  const key = `${file}\0${stat.size}\0${stat.mtimeMs}\0${tip}`
  const known = proofs.get(key)
  if (known !== undefined) return known
  const proven = (await mentions(file, tip)) && (await walkAncestry(file, tip))
  proofs.set(key, proven)
  if (proofs.size > ANCESTRY_PROOFS_KEPT) proofs.delete(proofs.keys().next().value!)
  return proven
}

async function walkAncestry(file: string, tip: string): Promise<boolean> {
  const passed = new Map<string, string | null>()
  const seen = new Set<string>()
  let want: string | null | undefined
  for await (const row of ancestryFromEnd(file)) {
    if (want === undefined) want = row.uuid
    if (row.uuid !== want) {
      passed.set(row.uuid, row.parent)
      if (passed.size > ANCESTRY_REORDER_ROWS) passed.delete(passed.keys().next().value!)
      continue
    }
    if (row.uuid === tip) return true
    seen.add(row.uuid)
    let link = row.parent
    // Parents the CLI wrote after this row were passed already.
    while (link && link !== tip && passed.has(link) && !seen.has(link)) {
      seen.add(link)
      link = passed.get(link) ?? null
    }
    if (link === tip) return true
    if (!link || seen.has(link)) return false
    want = link
  }
  return false
}

/** The transcript's first ancestry rows, from its start. */
async function firstAncestryRows(file: string, count: number): Promise<Array<{ row: AncestryRow; text: string }>> {
  const input = fs.createReadStream(file)
  const rows: Array<{ row: AncestryRow; text: string }> = []
  try {
    for await (const text of createInterface({ input, crlfDelay: Infinity })) {
      const row = ancestryRow(text)
      if (row) rows.push({ row, text })
      if (rows.length === count) break
    }
  } finally {
    input.destroy()
  }
  return rows
}

/** The chat a transcript was branched from: `/branch` copies the rows under their
 *  own ids and marks each copy with `forkedFrom`. */
function branchOrigin(first: { text: string } | undefined): string | null {
  const origin: unknown = first && JSON.parse(first.text).forkedFrom?.sessionId
  return typeof origin === 'string' ? origin : null
}

/** Whether one of the two is a branch made of the other: it repeats the history,
 *  yet both chats go on. A successor of a branch keeps the marks of the branch itself. */
export async function branchedOff(previous: string, next: string): Promise<boolean> {
  const own = branchOrigin((await firstAncestryRows(previous, 1))[0])
  if (own !== null && own === path.basename(next, '.jsonl')) return true
  const origin = branchOrigin((await firstAncestryRows(next, 1))[0])
  return origin !== null && origin !== own
}

/** Whether `next` holds the chat of `previous`, whose last row is `tip`, and what
 *  came after. A branch does too, but the chat it was made of stays its own. */
export async function succeeds(previous: string, tip: string, next: string): Promise<boolean> {
  return (await descendsFrom(next, tip)) && !(await branchedOff(previous, next))
}

/** Whether `next` continues the conversation of `previous`: it repeats the
 *  history, or its first row links to it. A chat the CLI starts by `/clear`
 *  begins with a row of its own, and a branch is a chat of its own. Null: `next`
 *  has no chat row yet. */
export async function continuesTranscript(previous: string, next: string): Promise<boolean | null> {
  const first = (await firstAncestryRows(next, 1))[0]?.row
  if (!first) return null
  if (await branchedOff(previous, next)) return false
  if ((await firstAncestryRows(previous, 1))[0]?.row.uuid === first.uuid) return true
  return (await mentions(previous, first.uuid)) || (first.parent !== null && (await mentions(previous, first.parent)))
}

/** Whether `next` is a chat the CLI started by `/clear`, not a copy of `previous`,
 *  which may itself have started so. Reads only the start of both files. */
export async function startedByClear(previous: string, next: string): Promise<boolean> {
  const rows = await firstAncestryRows(next, 3)
  if (!rows.length || rows[0]!.row.parent !== null) return false
  if (!rows.some(({ text }) => text.includes('<command-name>/clear</command-name>'))) return false
  const own = (await firstAncestryRows(previous, 1))[0]?.row.uuid
  return own !== undefined && own !== rows[0]!.row.uuid
}

/** The folder of `root` that holds the transcript of `id`. */
export async function transcriptFolder(root: string, id: string): Promise<string | null> {
  for (const entry of (await fsp.readdir(root, { withFileTypes: true }).catch(absent)) ?? []) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const dir = path.join(root, entry.name)
    if (await fsp.access(path.join(dir, `${id}.jsonl`)).then(() => true, absent)) return dir
  }
  return null
}
