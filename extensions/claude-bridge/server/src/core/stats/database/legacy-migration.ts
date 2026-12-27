import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import fs from 'node:fs'
import { initSchema } from './schema'
import { debugLog, warnLog } from '../../logging'

import { present } from '../../utils/file-state'

/** Only a fully checkpointed import may occupy the path used as the startup guard.
 * Startup is serialized by the database pool. Discard interrupted staging files. */
export async function migrateFromSqlite(sqlitePath: string, backupPath: string, duckdbPath: string): Promise<void> {
  if (present(duckdbPath)) throw new Error('Migration target already exists')
  const stage = duckdbPath + '.import'
  const clean = () => {
    fs.rmSync(stage + '.wal', { force: true })
    fs.rmSync(stage, { force: true })
  }
  clean()
  try {
    await copyLegacy(sqlitePath, stage)
    if (present(stage + '.wal')) throw new Error('Incomplete database checkpoint')
    if (present(duckdbPath)) throw new Error('Migration target changed')
    fs.renameSync(stage, duckdbPath)
  } catch (error) {
    clean()
    throw error
  }
  // Publication is the commit point. Never undo it on a backup failure.
  try {
    if (present(backupPath)) throw new Error('Previous backup retained')
    fs.renameSync(sqlitePath, backupPath)
  } catch (error) {
    warnLog('Imported SQLite left at the source path', { error: String(error) })
  }
}

async function copyLegacy(sqlitePath: string, duckdbPath: string): Promise<void> {
  let inst: DuckDBInstance | null = null
  let conn: DuckDBConnection | null = null
  try {
    inst = await DuckDBInstance.create(duckdbPath)
    conn = await inst.connect()
    // Run schema FIRST so all DuckDB tables exist with their proper
    // PRIMARY KEY / UNIQUE constraints. We then INSERT data from the
    // attached SQLite — `CREATE TABLE x AS SELECT * FROM legacy.x`
    // does NOT preserve constraints (DuckDB strips PK/UNIQUE from
    // CTAS), which would later break `INSERT … ON CONFLICT (col)`
    // queries that reference the PK.
    await initSchema(conn)
    await conn.run(`INSTALL sqlite`)
    await conn.run(`LOAD sqlite`)
    await conn.run(`ATTACH '${sqlitePath.replace(/'/g, "''")}' AS legacy (TYPE SQLITE, READ_ONLY)`)
    // Discover SQLite tables (only those that also exist in DuckDB
    // post-initSchema — legacy/dropped tables are skipped).
    const sqliteRows = (
      await conn.runAndReadAll(
        `SELECT table_name AS name FROM information_schema.tables
       WHERE table_catalog = 'legacy' AND table_schema = 'main'`,
      )
    ).getRowObjects()
    const sqliteTables = sqliteRows.map((r) => String(r.name))
    const duckRows = (
      await conn.runAndReadAll(
        `SELECT table_name AS name FROM information_schema.tables
       WHERE table_catalog = current_catalog() AND table_schema = 'main'`,
      )
    ).getRowObjects()
    const duckTables = new Set(duckRows.map((r) => String(r.name)))

    for (const t of sqliteTables) {
      if (!duckTables.has(t)) {
        debugLog(`skip table "${t}" — not in current DuckDB schema (legacy/dropped)`)
        continue
      }
      // Match column lists — INSERT only the columns DuckDB knows about.
      const duckColsRows = (
        await conn.runAndReadAll(
          `SELECT column_name FROM information_schema.columns
         WHERE table_catalog = current_catalog() AND table_schema = 'main' AND table_name = ?`,
          [t],
        )
      ).getRowObjects()
      const duckCols = duckColsRows.map((r) => String(r.column_name))
      const sqliteColsRows = (
        await conn.runAndReadAll(
          `SELECT column_name FROM information_schema.columns
         WHERE table_catalog = 'legacy' AND table_schema = 'main' AND table_name = ?`,
          [t],
        )
      ).getRowObjects()
      const sqliteCols = new Set(sqliteColsRows.map((r) => String(r.column_name)))
      const sharedCols = duckCols.filter((c) => sqliteCols.has(c))
      if (sharedCols.length === 0) {
        debugLog(`skip "${t}" — no common columns with legacy`)
        continue
      }
      const colList = sharedCols.map((c) => `"${c}"`).join(', ')
      // ON CONFLICT DO NOTHING — initSchema may have seeded sentinel
      // rows (e.g. `settings.session_meta_v1_seeded`); legacy SQLite
      // may have its own row for the same key. Skip duplicates.
      await conn.run(`INSERT OR IGNORE INTO "${t}" (${colList}) SELECT ${colList} FROM legacy."${t}"`)
      const cReader = await conn.runAndReadAll(`SELECT COUNT(*) AS n FROM "${t}"`)
      const n = cReader.getRowObjects()[0]!.n
      debugLog(`migrated table "${t}"`, { rows: Number(n), cols: sharedCols.length })
    }
    await conn.run(`DETACH legacy`)
    // initSchema seeded the empty target before the legacy rows were copied.
    // Let the normal reopen backfill owners from those imported sessions.
    await conn.run("DELETE FROM settings WHERE key = 'session_owners_v1'")
    await conn.run('CHECKPOINT')
  } finally {
    try {
      conn?.disconnectSync()
    } finally {
      inst?.closeSync()
    }
  }
}
