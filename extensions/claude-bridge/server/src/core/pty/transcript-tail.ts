// The latest value a transcript records, read from its end: a resumed chat keeps
// the model, effort and permission mode it last ran with.
import fs from 'node:fs'

interface TailEntry {
  type?: string
  model?: unknown
  effort?: unknown
  timestamp?: unknown
  engine?: unknown
  permissionMode?: unknown
  isSidechain?: unknown
  message?: { model?: unknown }
}

export interface TailValue {
  value: string
  timestamp: string
}

/** How far back a value is looked for. */
const TAIL_BYTES = 8 * 1024 * 1024
/** The value is nearly always in the last rows: read this much, then twice as much. */
const FIRST_READ = 128 * 1024
const NEWLINE = 0x0a

/** Latest assistant row with `key` for which `pick` yields a value. */
export function lastAssistantFieldFromJsonlTail(
  jsonlPath: string,
  key: string,
  pick: (entry: TailEntry) => string | null,
): TailValue | null {
  return lastFieldFromJsonlTail(jsonlPath, key, (entry) => (entry.type === 'assistant' ? pick(entry) : null))
}

/** Latest row (bounded 8 MiB tail) with `key` for which `pick` yields a value.
 *  Only rows that name the key are parsed: this runs while a chat opens, on the
 *  thread that serves every other chat. */
export function lastFieldFromJsonlTail(
  jsonlPath: string,
  key: string,
  pick: (entry: TailEntry) => string | null,
): TailValue | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(jsonlPath, 'r')
    return search(fd, `"${key}"`, pick)
  } catch {
    return null // missing or unreadable transcript: let Claude Code restore it
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function search(fd: number, name: string, pick: (entry: TailEntry) => string | null): TailValue | null {
  const { size } = fs.fstatSync(fd)
  const tail = Buffer.allocUnsafe(Math.min(size, TAIL_BYTES))
  const start = size - tail.length
  // The tail is filled from its end: bytes from `loaded` on are read, rows from
  // `seen` on hold no value.
  let loaded = tail.length
  let seen = tail.length
  for (let want = FIRST_READ; loaded > 0; want *= 2) {
    const from = Math.max(0, loaded - want)
    readFully(fd, tail.subarray(from, loaded), start + from)
    loaded = from
    for (;;) {
      const at = tail.subarray(loaded, seen).lastIndexOf(name)
      // The name may lie across two reads: its first bytes are looked at again.
      if (at < 0) {
        seen = Math.min(seen, loaded + name.length - 1)
        break
      }
      const newline = tail.subarray(loaded, loaded + at).lastIndexOf(NEWLINE)
      // The row starts in a part not read yet, or before the tail.
      if (newline < 0 && (loaded > 0 || start > 0)) break
      const row = loaded + newline + 1
      const end = tail.indexOf(NEWLINE, loaded + at)
      const hit = valueOf(tail.toString('utf8', row, end < 0 ? tail.length : end), pick)
      if (hit) return hit
      seen = row
    }
  }
  return null
}

function readFully(fd: number, into: Buffer, position: number): void {
  for (let read = 0; read < into.length;) {
    const count = fs.readSync(fd, into, read, into.length - read, position + read)
    if (count === 0) throw new Error('the transcript became shorter')
    read += count
  }
}

function valueOf(row: string, pick: (entry: TailEntry) => string | null): TailValue | null {
  let entry: TailEntry
  try {
    entry = JSON.parse(row) as TailEntry
  } catch {
    return null // a torn row
  }
  const value = pick(entry)
  return value ? { value, timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : '' } : null
}
