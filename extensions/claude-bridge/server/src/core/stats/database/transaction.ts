// One transaction of the statistics database: all of `write` or none of it. The
// failure that ended it is the one reported, whatever the rollback says.
import type { DuckDBConnection } from '@duckdb/node-api'
import { warnLog } from '../../logging'
import { withStatsWrite, type WriteOptions } from './write-lock'

/** For a caller that already holds the write turn (write-lock.ts). */
export async function transaction<T>(db: DuckDBConnection, name: string, write: () => Promise<T>): Promise<T> {
  await db.run('BEGIN')
  try {
    const value = await write()
    await db.run('COMMIT')
    return value
  } catch (error) {
    await db.run('ROLLBACK').catch((failure) => warnLog(`stats: ${name} rollback failed`, { error: String(failure) }))
    throw error
  }
}

/** Waits for its turn to write, then runs `write` as one transaction. */
export function writeTransaction<T>(
  db: DuckDBConnection,
  name: string,
  write: () => Promise<T>,
  options?: WriteOptions,
): Promise<T> {
  return withStatsWrite(() => transaction(db, name, write), options)
}
