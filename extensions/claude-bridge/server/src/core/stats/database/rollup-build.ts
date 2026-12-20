import type { DuckDBConnection } from '@duckdb/node-api'

export const BUILD_CHUNKS = 32

export type BuildBatch =
  { kind: 'empty' | 'whole'; done: number } | { kind: 'partition'; events: string; stored: string; done: number }

// Group adjacent hash partitions for modest histories. A checkpoint always
// counts the same 32 partitions, so older builds can resume this plan too.
const ROWS_PER_BATCH = 256

export function readProgress(value: unknown): number {
  const progress = Number(value)
  // A damaged checkpoint must not silently publish an incomplete build.
  return Number.isInteger(progress) && progress >= 0 && progress <= BUILD_CHUNKS ? progress : 0
}

/** Read size and checkpoint from one snapshot. Bound the probe and include
 * old aggregates in the cost of a rebuild after raw events were deleted. */
export async function planRollupBuild(db: DuckDBConnection): Promise<{ progress: number; batches: BuildBatch[] }> {
  const probe = await db.runAndReadAll(`
    SELECT (SELECT value FROM settings WHERE key = 'stats_rollup_progress'), count(*) FROM (
      SELECT 1 FROM jsonl_events
      UNION ALL SELECT 1 FROM proxy_usage
      UNION ALL SELECT 1 FROM stats_rollup
      LIMIT ${ROWS_PER_BATCH * BUILD_CHUNKS}
    )`)
  const [checkpoint, rows] = probe.getRows()[0]!
  const progress = readProgress(checkpoint)
  if (checkpoint === null && rows === 0n) return { progress, batches: [{ kind: 'empty', done: BUILD_CHUNKS }] }
  return { progress, batches: buildBatches(Number(rows), progress) }
}

function buildBatches(rows: number, progress: number): BuildBatch[] {
  if (progress === 0 && rows <= ROWS_PER_BATCH) return [{ kind: 'whole', done: BUILD_CHUNKS }]
  const count = Math.min(BUILD_CHUNKS - progress, Math.max(1, Math.ceil(rows / ROWS_PER_BATCH)))

  // The stored sid is hash(session_id). Never split a session across batches.
  const batches: BuildBatch[] = []
  let chunk = progress
  for (let remaining = count; remaining > 0; remaining--) {
    const width = Math.ceil((BUILD_CHUNKS - chunk) / remaining)
    const done = chunk + width
    const range = width === 1 ? `= ${chunk}` : `BETWEEN ${chunk} AND ${done - 1}`
    batches.push({
      kind: 'partition',
      events: `hash(session_id) % ${BUILD_CHUNKS} ${range}`,
      stored: `sid % ${BUILD_CHUNKS} ${range}`,
      done,
    })
    chunk = done
  }
  return batches
}

/** Persist readiness in the same transaction as the final rows and checkpoint. */
export async function saveBuildProgress(db: DuckDBConnection, done: number, version: string): Promise<void> {
  const final = done === BUILD_CHUNKS
  const rows = final ? "('stats_rollup_progress', ?), ('stats_rollup_built', ?)" : "('stats_rollup_progress', ?)"
  await db.run(
    `INSERT INTO settings (key, value) VALUES ${rows} ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    final ? [String(done), version] : [String(done)],
  )
}
