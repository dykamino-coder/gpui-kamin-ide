// The files of a database compaction (maintenance.ts) and how the compacted
// copy takes the database's place:
//   1. tmp  → next   the copy is complete and compared with the original
//   2. main → old    the original steps aside
//   3. next → main
//   4. the database opens on main and is read (lifecycle.ts)
//   5. old is removed
// `old` beside `main` therefore means "not checked yet". Until step 5 the
// original comes back when main does not open, in the same run or after a
// crash at any point.

import { present } from '../../utils/file-state'
import fs from 'node:fs'
import path from 'node:path'
import type { DuckDBConnection } from '@duckdb/node-api'
import { warnLog } from '../../logging'

export function compactionFiles(main: string) {
  return {
    main,
    wal: `${main}.wal`,
    tmp: path.join(path.dirname(main), 'proxy.compacting.duckdb'),
    next: `${main}.next`,
    old: `${main}.old`,
    /** A compacted file that did not open, kept when it may hold newer rows. */
    rejected: `${main}.rejected`,
  }
}

export function removeQuietly(file: string): void {
  try {
    fs.rmSync(file, { force: true })
  } catch (error) {
    warnLog('stats: temporary file removal failed', { error: String(error) })
  }
}

/** Remove a copy that was not finished, with its write-ahead log. */
export function removeHalfCopy(main: string): void {
  const { tmp } = compactionFiles(main)
  removeQuietly(tmp)
  removeQuietly(`${tmp}.wal`)
}

/** Throws unless the copy attached as `copy` holds as many rows of every table
 *  as the database it was made from. */
export async function compareCopy(conn: DuckDBConnection, original: string, copy: string): Promise<void> {
  const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`
  const tables = (
    await conn.runAndReadAll(
      'SELECT schema_name, table_name FROM duckdb_tables() WHERE database_name = ? AND NOT temporary',
      [original],
    )
  ).getRowObjects() as Array<{ schema_name: string; table_name: string }>
  for (const t of tables) {
    const rows = async (database: string) => {
      const name = [database, t.schema_name, t.table_name].map(quoted).join('.')
      return (await conn.runAndReadAll(`SELECT COUNT(*) AS n FROM ${name}`)).getRowObjects()[0]!.n
    }
    if ((await rows(original)) !== (await rows(copy)))
      throw new Error(`The compacted copy lost rows of ${t.table_name}`)
  }
}

/** Steps 1-3. The pool is closed. */
export function swapIn(main: string): void {
  const p = compactionFiles(main)
  // Its write-ahead log would be left behind, and its rows with it.
  if (present(`${p.tmp}.wal`)) throw new Error('The compacted copy was not written whole')
  const existing = present(p.main)
  fs.rmSync(p.rejected, { force: true }) // its presence tells how the opening went
  fs.renameSync(p.tmp, p.next)
  if (existing) fs.renameSync(p.main, p.old)
  removeQuietly(p.wal) // belongs to the original, which was checkpointed
  fs.renameSync(p.next, p.main)
}

/** Put the original back in place of a compacted file that did not open.
 *  False: there is no original to put back. */
export function putOriginalBack(main: string): boolean {
  const p = compactionFiles(main)
  if (!present(p.old)) return false
  if (present(p.main)) fs.renameSync(p.main, p.rejected)
  removeQuietly(p.wal)
  fs.renameSync(p.old, p.main)
  return true
}

/** Finish or undo a compaction the previous process did not get through.
 *  Runs before the database opens; a failure must stop the opening, which
 *  would create an empty database in the missing one's place. */
export function recoverSwap(main: string): void {
  const p = compactionFiles(main)
  removeHalfCopy(main)
  if (present(p.main)) {
    removeQuietly(p.next) // the original has not stepped aside
    return
  }
  if (present(p.next)) {
    removeQuietly(p.wal)
    fs.renameSync(p.next, p.main)
    warnLog('[db-maint] finishing the database compaction the last run did not get through')
  } else if (putOriginalBack(main)) warnLog('[db-maint] restored the database from before an interrupted compaction')
}

/** Steps 4-5: main has just opened. Read it, then drop the original. */
export async function confirmSwap(conn: DuckDBConnection, main: string): Promise<void> {
  const { old } = compactionFiles(main)
  if (!present(old)) return
  await conn.runAndReadAll('SELECT COUNT(*) FROM jsonl_events')
  removeQuietly(old)
}
