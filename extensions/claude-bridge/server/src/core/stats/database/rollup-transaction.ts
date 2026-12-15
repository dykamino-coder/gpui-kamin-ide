import type { DuckDBConnection } from '@duckdb/node-api'
import { warnLog } from '../../logging'

/** The caller already holds the stats write lock. Keep the original failure
 * even if the connection also rejects the rollback. */
export async function rollupTransaction<T>(
  db: DuckDBConnection,
  operation: string,
  write: () => Promise<T>,
): Promise<T> {
  await db.run('BEGIN')
  try {
    const value = await write()
    await db.run('COMMIT')
    return value
  } catch (err) {
    await db
      .run('ROLLBACK')
      .catch((error) => warnLog(`[stats-rollup] ${operation} rollback failed`, { error: String(error) }))
    throw err
  }
}
