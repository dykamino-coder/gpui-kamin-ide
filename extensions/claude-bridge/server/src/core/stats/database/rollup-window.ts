// Windowed refresh of the stats rollup: a turn appends a few events to a
// session, so only the session's buckets from that point on change.
//
// Re-reading a whole live session on every turn cost ~0.5 s for a 1,000-event
// chat: its rows are interleaved with every other session's appends, so the
// session-index fetch decompresses one vector per row and column. The window
// reads only recent rows, which sit together at the table's end.
//
// `stats_rollup_window` holds "this session changed from `from_ts` on"; a
// session in `stats_rollup_dirty` is recomputed whole and takes precedence.
// Both are written in the same transaction as the events they describe.
//
// Exactness: a level-1 row is a pure function of its bucket's events, except
// that assistant rows are deduplicated per (session, message id) - the latest
// row carries the group's MAX counters, and a proxy row is dropped when its
// transcript twin exists. The window therefore starts at a 15-minute bucket
// boundary that no such group crosses (widenWindows); every older bucket is
// then unchanged, and its level-1 rows stay as they are.
import type { DuckDBConnection } from '@duckdb/node-api'

export const WINDOW_TABLE = 'stats_rollup_window'
/** Widening rounds before a session falls back to a whole recompute. */
const MAX_WIDEN_ROUNDS = 8

export async function initWindowSchema(db: DuckDBConnection): Promise<void> {
  await db.run(`CREATE TABLE IF NOT EXISTS ${WINDOW_TABLE} (session_id TEXT PRIMARY KEY, from_ts TIMESTAMP NOT NULL)`)
}

const UPSERT = `ON CONFLICT (session_id) DO UPDATE SET from_ts = LEAST(${WINDOW_TABLE}.from_ts, excluded.from_ts)`

/** A proxy usage row changed: its own session and every session holding its
 *  transcript twin, each from the earliest row sharing the message id. */
export function markProxyDirtySql(messageId: string): { sql: string; params: string[] } {
  return {
    sql: `INSERT INTO ${WINDOW_TABLE} (session_id, from_ts)
      SELECT session_id, MIN(ts) FROM (
        SELECT session_id, timestamp::TIMESTAMP AS ts FROM proxy_usage WHERE message_id = $1
        UNION ALL SELECT session_id, timestamp::TIMESTAMP FROM jsonl_events WHERE message_id = $1
      ) GROUP BY session_id ${UPSERT}`,
    params: [messageId],
  }
}

/** Transcript rows were inserted or updated: their sessions from their
 *  earliest stored timestamp (a conflicting row keeps its own session and time).
 *  A subagent's row also ends its proxy twin, which counted in the chat itself. */
export function markRowsDirtySql(uuids: string[]): { sql: string; params: string[] } {
  const ids = [...new Set(uuids.filter(Boolean))]
  return {
    sql: `INSERT INTO ${WINDOW_TABLE} (session_id, from_ts)
      WITH changed AS MATERIALIZED (SELECT session_id, timestamp, message_id FROM jsonl_events
        WHERE uuid IN (${ids.map(() => '?').join(', ')}))
      SELECT session_id, MIN(timestamp::TIMESTAMP) FROM (
        SELECT session_id, timestamp FROM changed
        UNION ALL SELECT p.session_id, p.timestamp FROM proxy_usage p JOIN changed c ON c.message_id = p.message_id
      ) GROUP BY session_id ${UPSERT}`,
    params: ids,
  }
}

export interface Window {
  sessionId: string
  /** hash(session_id) as text: the level-1 `sid`. */
  h: string
  /** Window start, a 15-minute bucket boundary: 'YYYY-MM-DD HH:MM:SS' (UTC). */
  cut: string
}

const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`
const BUCKET = (ts: string) => `strftime(time_bucket(INTERVAL 15 MINUTE, ${ts}), '%Y-%m-%d %H:%M:%S')`

type SessionKey = { session_id: string; h: string }

/** Sample both queues in one snapshot under the write lock. Limit each arm
 * independently: UNION ALL has no ordering guarantee. Whole sessions always
 * win, even if a different session's window is returned first. */
export async function pendingRollup(
  db: DuckDBConnection,
  limit: number,
): Promise<{ whole: SessionKey[] } | { windows: Window[] }> {
  const rows = (
    await db.runAndReadAll(
      `SELECT session_id, CAST(hash(session_id) AS VARCHAR) AS h, ${BUCKET('from_ts')} AS cut FROM (
         (SELECT session_id, NULL::TIMESTAMP AS from_ts FROM stats_rollup_dirty LIMIT ${limit})
         UNION ALL
         (SELECT session_id, from_ts FROM ${WINDOW_TABLE} LIMIT ${limit})
       )`,
    )
  ).getRowObjects() as Array<SessionKey & { cut: string | null }>
  const whole: SessionKey[] = []
  const windows: Window[] = []
  for (const row of rows) {
    if (row.cut === null) whole.push(row)
    else windows.push({ sessionId: row.session_id, h: row.h, cut: row.cut })
  }
  return whole.length ? { whole } : { windows }
}

/** Raw-event predicate (jsonl_events or proxy_usage, unqualified columns) for
 *  the windows. The text bound lets DuckDB skip old storage by its min/max
 *  statistics; a day of margin covers any UTC offset in a stored timestamp,
 *  and the exact cut is the cast comparison. */
export function rawWindowFilter(windows: Window[]): string {
  const earliest = windows.reduce((m, w) => (w.cut < m ? w.cut : m), windows[0]!.cut)
  const bound = new Date(Date.parse(earliest.replace(' ', 'T') + 'Z') - 86_400_000).toISOString().slice(0, 10)
  const each = windows.map(
    (w) => `(session_id = ${quote(w.sessionId)} AND timestamp::TIMESTAMP >= TIMESTAMP '${w.cut}')`,
  )
  return `(timestamp >= '${bound}' AND (${each.join(' OR ')}))`
}

/** Level-1 rows inside the windows. */
export function l1WindowFilter(windows: Window[]): string {
  return `(${windows.map((w) => `(sid = ${w.h}::UBIGINT AND bucket >= TIMESTAMP '${w.cut}')`).join(' OR ')})`
}

/** Level-1 rows of the windows' whole sessions. */
export function l1SessionFilter(windows: Window[]): string {
  return `sid IN (${windows.map((w) => `${w.h}::UBIGINT`).join(', ')})`
}

/** Move each cut back until no assistant message group (transcript rows and
 *  proxy rows sharing a message id) has rows on both sides of it. Returns the
 *  windows that settled and the sessions that did not (recompute them whole). */
export async function widenWindows(
  db: DuckDBConnection,
  windows: Window[],
): Promise<{ settled: Window[]; whole: string[] }> {
  let open = windows.map((w) => ({ ...w }))
  for (let round = 0; round < MAX_WIDEN_ROUNDS; round++) {
    const keys = (
      await db.runAndReadAll(
        `SELECT DISTINCT message_id FROM (
          SELECT message_id FROM jsonl_events WHERE ${rawWindowFilter(open)} AND type = 'assistant' AND COALESCE(message_id, '') != ''
          UNION ALL SELECT message_id FROM proxy_usage WHERE ${rawWindowFilter(open)}
        )`,
      )
    ).getRowObjects() as Array<{ message_id: string }>
    if (keys.length === 0) return { settled: open, whole: [] }
    const inKeys = `message_id IN (${keys.map((k) => quote(k.message_id)).join(', ')})`
    const inSessions = `session_id IN (${open.map((w) => quote(w.sessionId)).join(', ')})`
    // Each statement's bare `message_id IN (...)` is served by its index.
    const earliest = (
      await db.runAndReadAll(
        `SELECT session_id, ${BUCKET('MIN(ts)')} AS b FROM (
          SELECT session_id, timestamp::TIMESTAMP AS ts FROM (SELECT * FROM jsonl_events WHERE ${inKeys}) WHERE type = 'assistant' AND ${inSessions}
          UNION ALL SELECT session_id, timestamp::TIMESTAMP FROM (SELECT * FROM proxy_usage WHERE ${inKeys}) WHERE ${inSessions}
        ) GROUP BY session_id`,
      )
    ).getRowObjects() as Array<{ session_id: string; b: string }>
    let moved = false
    for (const row of earliest) {
      const w = open.find((x) => x.sessionId === row.session_id)
      if (w && row.b < w.cut) {
        w.cut = row.b
        moved = true
      }
    }
    if (!moved) return { settled: open, whole: [] }
  }
  // Still moving: chained groups reach further back than is worth chasing.
  const whole = open.map((w) => w.sessionId)
  open = []
  return { settled: open, whole }
}
