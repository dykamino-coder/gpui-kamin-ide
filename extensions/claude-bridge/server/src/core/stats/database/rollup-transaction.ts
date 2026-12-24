import type { DuckDBConnection } from '@duckdb/node-api'
import { warnLog } from '../../logging'

const listeners = new Set<() => void>()
/** Called after every committed change of the rollup. */
export function onRollupWritten(listener: () => void): void {
  listeners.add(listener)
}

/** The caller already holds the stats write lock. Keep the original failure
 * even if the connection also rejects the rollback. */
export async function rollupTransaction<T>(
  db: DuckDBConnection,
  operation: string,
  write: () => Promise<T>,
): Promise<T> {
  await db.run('BEGIN')
  let value: T
  try {
    value = await write()
    await db.run('COMMIT')
  } catch (err) {
    await db
      .run('ROLLBACK')
      .catch((error) => warnLog(`[stats-rollup] ${operation} rollback failed`, { error: String(error) }))
    throw err
  }
  for (const listener of listeners) listener()
  return value
}
