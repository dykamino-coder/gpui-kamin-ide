// A batch of `jsonl_events` rows before the insert.
//
// `INSERT … ON CONFLICT DO NOTHING` protects only from rows that are committed
// ALREADY. DuckDB notices two equal uuids inside one transaction only at COMMIT, and
// a failed COMMIT ends the process (see `database/write-lock.ts`). The JSONL of the
// Claude CLI has such repeats: after `/resume` or a compact a record with the same
// uuid is in the file twice. So they are removed here, before the database.

/** Keeps the first row of each uuid (column 0); the order stays. */
export function dedupeByUuid<T extends unknown[]>(rows: readonly T[]): T[] {
  const seen = new Set<unknown>()
  const out: T[] = []
  for (const row of rows) {
    const uuid = row[0]
    if (seen.has(uuid)) continue
    seen.add(uuid)
    out.push(row)
  }
  return out
}
