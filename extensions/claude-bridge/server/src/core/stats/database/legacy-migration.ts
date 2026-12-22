import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import fs from 'node:fs'
import { initSchema } from './schema'
import { debugLog, warnLog } from '../../logging'

/** Open SQLite with DuckDB's `sqlite_scanner` and copy every user table
 *  into a fresh DuckDB file. On any failure: delete the partial DuckDB
 *  file and re-throw — boot will retry on next start, no data lost. */
export async function migrateFromSqlite(sqlitePath: string, backupPath: string, duckdbPath: string): Promise<void> {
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
    fs.renameSync(sqlitePath, backupPath)
    debugLog('SQLite → DuckDB migration complete; SQLite renamed to .pre-duckdb-backup')
  } catch (err) {
    warnLog('SQLite → DuckDB migration FAILED, rolling back', { error: String(err) })
    try {
      conn?.disconnectSync?.()
    } catch (error) {
      warnLog('stats: migration disconnect failed', { error: String(error) })
    }
    try {
      inst?.closeSync?.()
    } catch (error) {
      warnLog('stats: migration instance close failed', { error: String(error) })
    }
    try {
      fs.rmSync(duckdbPath, { force: true })
    } catch (error) {
      warnLog('stats: migration cleanup failed', { error: String(error) })
    }
    throw err
  } finally {
    try {
      conn?.disconnectSync?.()
    } catch (error) {
      warnLog('stats: migration final disconnect failed', { error: String(error) })
    }
    try {
      inst?.closeSync?.()
    } catch (error) {
      warnLog('stats: migration final close failed', { error: String(error) })
    }
  }
}
