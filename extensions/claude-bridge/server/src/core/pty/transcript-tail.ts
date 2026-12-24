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

/** Latest assistant row for which `pick` yields a value. */
export function lastAssistantFieldFromJsonlTail(
  jsonlPath: string,
  pick: (entry: TailEntry) => string | null,
): { value: string; timestamp: string } | null {
  return lastFieldFromJsonlTail(jsonlPath, (entry) => (entry.type === 'assistant' ? pick(entry) : null))
}

/** Latest row (bounded 8 MiB tail) for which `pick` yields a value. */
export function lastFieldFromJsonlTail(
  jsonlPath: string,
  pick: (entry: TailEntry) => string | null,
): { value: string; timestamp: string } | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(jsonlPath, 'r')
    const size = fs.fstatSync(fd).size
    const maxBytes = 8 * 1024 * 1024
    const start = Math.max(0, size - maxBytes)
    const buffer = Buffer.alloc(size - start)
    let read = 0
    while (read < buffer.length) {
      const count = fs.readSync(fd, buffer, read, buffer.length - read, start + read)
      if (count === 0) break
      read += count
    }
    const text = buffer.subarray(0, read).toString('utf8')
    const lines = text.slice(start === 0 ? 0 : text.indexOf('\n') + 1).split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      let entry: TailEntry
      try {
        entry = JSON.parse(lines[i]!)
      } catch {
        continue
      }
      const value = pick(entry)
      if (value) return { value, timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : '' }
    }
  } catch {
    /* missing or unreadable transcript: let Claude Code restore it */
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
  return null
}
