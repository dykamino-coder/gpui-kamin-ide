// How big the statistics database is, and what fills it.
import fs from 'fs'
import { getDb, getDuckDbPath } from './lifecycle'
import { warnLog } from '../../logging'

export interface TableDiag {
  table: string
  rows: number
  textMB: number
}
export interface DbDiag {
  fileMB: number
  tables: TableDiag[]
  sumTextMB: number
  freeBlockRatio: number | null
}
export function num(v: unknown): number {
  return typeof v === 'bigint' ? Number(v) : Number(v ?? 0)
}

async function listTables(db: Awaited<ReturnType<typeof getDb>>): Promise<string[]> {
  const rows = (
    await db.runAndReadAll(
      `SELECT table_name FROM information_schema.tables
     WHERE table_catalog = current_catalog() AND table_schema = 'main' AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
    )
  ).getRowObjects()
  return rows.map((r) => String((r as { table_name: unknown }).table_name))
}

async function varcharCols(db: Awaited<ReturnType<typeof getDb>>, table: string): Promise<string[]> {
  const rows = (
    await db.runAndReadAll(
      `SELECT column_name FROM information_schema.columns
     WHERE table_catalog = current_catalog() AND table_schema = 'main'
       AND table_name = ? AND data_type = 'VARCHAR'`,
      [table],
    )
  ).getRowObjects()
  return rows.map((r) => String((r as { column_name: unknown }).column_name))
}

/** File size and block accounting: what decides a compaction. Reads no table, so
 *  the periodic tick leaves DuckDB's buffer pool as it was; a scan of the tables
 *  would keep their pages in the server's memory until the next one. */
export async function dbSize(): Promise<Pick<DbDiag, 'fileMB' | 'freeBlockRatio'>> {
  const db = await getDb()
  let fileMB = 0
  try {
    fileMB = Math.round(fs.statSync(getDuckDbPath()).size / 1048576)
  } catch (error) {
    warnLog('stats: database size read failed', { error: String(error) })
  }

  // PRAGMA database_size exposes block accounting → fragmentation signal.
  let freeBlockRatio: number | null = null
  try {
    const dsRows = (await db.runAndReadAll(`PRAGMA database_size`)).getRowObjects() as Array<Record<string, unknown>>
    const ds = dsRows[0]
    if (ds) {
      const total = num(ds.total_blocks)
      const free = num(ds.free_blocks)
      if (total > 0) freeBlockRatio = Math.round((free / total) * 100) / 100
    }
  } catch (error) {
    warnLog('stats: database block accounting read failed', { error: String(error) })
  }
  return { fileMB, freeBlockRatio }
}

/** Per-table row counts + VARCHAR text megabytes + file size, for a person who
 *  asks: it reads every text column. Mirrors the user's manual MODE=diag script,
 *  but in-process. */
export async function dbDiag(): Promise<DbDiag> {
  const db = await getDb()
  const out: TableDiag[] = []
  let sumText = 0
  for (const table of await listTables(db)) {
    const cols = await varcharCols(db, table)
    const lenExpr = cols.length ? cols.map((c) => `COALESCE(strlen("${c}"),0)`).join('+') : '0'
    const row = (
      await db.runAndReadAll(`SELECT COUNT(*) AS n, COALESCE(SUM(${lenExpr}),0) AS b FROM "${table}"`)
    ).getRowObjects()[0] as { n: unknown; b: unknown }
    const mb = num(row.b) / 1048576
    sumText += mb
    out.push({ table, rows: num(row.n), textMB: Math.round(mb) })
  }
  out.sort((a, b) => b.textMB - a.textMB)
  return { ...(await dbSize()), tables: out, sumTextMB: Math.round(sumText) }
}
