// The rows a CLI stored in its transcript since a moment, read from the file
// itself: when the CLI is gone the watcher may not have reached its last rows.
import fs from 'node:fs'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { parseJsonlLine } from './jsonl-line'

const FIRST_READ = 256 * 1024
const MAX_READ = 8 * 1024 * 1024
/** Rows are stored a little out of the order of their times. */
const REORDER_MS = 60_000

/** Undefined: the file cannot show what was stored since then. */
export function storedRowsSince(session: PtySession, since: number | undefined): JsonlEntry[] | undefined {
  if (since === undefined) return undefined
  try {
    session.segmentPump?.flush()
    const file = session.jsonlWatcher?.getFilePath()
    if (!file) return undefined
    for (let bytes = FIRST_READ; bytes <= MAX_READ; bytes *= 2) {
      const { rows, whole } = tail(file, bytes)
      if (whole || rows.some((row) => Date.parse(row.timestamp ?? '') < since - REORDER_MS)) return rows
    }
  } catch {
    // An unreadable transcript proves nothing.
  }
  return undefined
}

function tail(file: string, bytes: number): { rows: JsonlEntry[]; whole: boolean } {
  const fd = fs.openSync(file, 'r')
  try {
    const { size } = fs.fstatSync(fd)
    const start = Math.max(0, size - bytes)
    const buffer = Buffer.alloc(size - start)
    const read = fs.readSync(fd, buffer, 0, buffer.length, start)
    const lines = buffer.toString('utf8', 0, read).split('\n')
    if (start > 0) lines.shift()
    return { rows: lines.flatMap((line) => parseJsonlLine(line) ?? []), whole: start === 0 }
  } finally {
    fs.closeSync(fd)
  }
}
