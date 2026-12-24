import type { DuckDBConnection } from '@duckdb/node-api'
import { transaction } from './transaction'

const listeners = new Set<() => void>()
/** Called after every committed change of the rollup. */
export function onRollupWritten(listener: () => void): void {
  listeners.add(listener)
}

/** The caller already holds the stats write lock. */
export async function rollupTransaction<T>(
  db: DuckDBConnection,
  operation: string,
  write: () => Promise<T>,
): Promise<T> {
  const value = await transaction(db, `rollup ${operation}`, write)
  for (const listener of listeners) listener()
  return value
}
