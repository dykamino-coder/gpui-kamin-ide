// How far into a transcript the sweeper has read (`jsonl_offsets`). The place is
// good only while the file is the one that was read: a file truncated, replaced
// or rewritten since is read again from its start.
import { createHash } from 'crypto'
import type { DuckDBConnection } from '@duckdb/node-api'
import fsp from 'fs/promises'
import type { CostState } from '@kamin/bridge-contracts/engine-cost-projection'
import { debugLog } from '../logging'

/** Raised when a transcript is to be read differently: every file starts over. */
const PROJECTION_VERSION = 4
const ANCHOR_BYTES = 4096

/** A transcript as it was when this pass began. */
export interface TranscriptStamp {
  path: string
  size: number
  mtimeMs: number
  identity: string
  /** Changes with any change of the file. */
  signature: string
}

export async function stampTranscript(path: string): Promise<TranscriptStamp | null> {
  try {
    const { dev, ino, birthtimeMs, size, mtimeMs } = await fsp.stat(path)
    const identity = `${dev}:${ino}:${birthtimeMs}`
    return { path, size, mtimeMs, identity, signature: `${identity}:${size}:${mtimeMs}` }
  } catch (error) {
    debugLog('jsonl-sweeper file unavailable', { error: String(error) })
    return null
  }
}

/** Hash of the bytes just before `offset`: reading resumes only where the same
 *  content still ends. Null at the start of a file or when it cannot be read. */
async function anchorAt(path: string, offset: number): Promise<string | null> {
  if (offset <= 0) return null
  try {
    const file = await fsp.open(path, 'r')
    try {
      const start = Math.max(0, offset - ANCHOR_BYTES)
      const bytes = Buffer.alloc(offset - start)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, start)
      return createHash('sha256').update(bytes.subarray(0, bytesRead)).digest('base64')
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}

interface OffsetRow {
  last_offset: bigint | number
  last_size: bigint | number
  last_mtime: number | null
  file_identity: string | null
  projection_version: number | null
  projection_state: string | null
  offset_anchor: string | null
}

const SQL_GET_OFFSET = `
  SELECT last_offset, last_size, last_mtime, file_identity, projection_version, projection_state, offset_anchor
  FROM jsonl_offsets WHERE file_path = ?
`

const SQL_UPSERT_OFFSET = `
  INSERT INTO jsonl_offsets (file_path, last_offset, last_size, last_scanned_at, last_mtime, file_identity,
    projection_version, projection_state, offset_anchor)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (file_path) DO UPDATE SET
    last_offset = excluded.last_offset,
    last_size = excluded.last_size,
    last_scanned_at = excluded.last_scanned_at,
    last_mtime = excluded.last_mtime,
    file_identity = excluded.file_identity,
    projection_version = excluded.projection_version,
    projection_state = excluded.projection_state,
    offset_anchor = excluded.offset_anchor
`

export interface SweepCursor {
  /** The first byte not read yet. */
  offset: number
  /** What the accounting carries over from the bytes before it. */
  state?: CostState
  /** The stored place is the end of exactly this file: nothing to store. */
  atEnd: boolean
}

export async function readCursor(db: DuckDBConnection, file: TranscriptStamp): Promise<SweepCursor> {
  const row = ((await db.runAndReadAll(SQL_GET_OFFSET, [file.path])).getRowObjects() as unknown as OffsetRow[])[0]
  if (!row) return { offset: 0, atEnd: false }
  const offset = Number(row.last_offset)
  const size = Number(row.last_size)
  const sameTime = row.last_mtime === file.mtimeMs
  const rewritten =
    size > file.size ||
    (row.file_identity !== null && row.file_identity !== file.identity) ||
    (row.last_mtime !== null && !sameTime && size === file.size)
  // The same file and a larger size, yet rewritten in place: the bytes before
  // the cursor are no longer those read.
  const moved = async () => row.offset_anchor !== null && row.offset_anchor !== (await anchorAt(file.path, offset))
  if (Number(row.projection_version) !== PROJECTION_VERSION || rewritten || (offset > 0 && (await moved())))
    return { offset: 0, atEnd: false }
  return {
    offset,
    state: offset && row.projection_state ? (JSON.parse(row.projection_state) as CostState) : undefined,
    atEnd: offset === file.size && size === file.size && row.file_identity === file.identity && sameTime,
  }
}

/** Part of the transaction that stores what was read up to `offset`. */
export async function saveCursor(
  db: DuckDBConnection,
  file: TranscriptStamp,
  offset: number,
  state: CostState,
): Promise<void> {
  await db.run(SQL_UPSERT_OFFSET, [
    file.path,
    offset,
    file.size,
    new Date().toISOString(),
    file.mtimeMs,
    file.identity,
    PROJECTION_VERSION,
    JSON.stringify(state),
    await anchorAt(file.path, offset),
  ])
}
