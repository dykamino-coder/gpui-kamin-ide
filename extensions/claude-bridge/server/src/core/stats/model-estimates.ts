// Models for the rows that name none: a compaction's usage, a Codex subagent
// started without a model, an old Claude line. An engine that names its model
// keeps it. Otherwise the row takes the model of the nearest answer, marked
// `model_estimated`: the latest answer before it on the same engine, else the
// first one after it. A subagent that never named a model takes its parent's.

import type { DuckDBConnection, DuckDBValue } from '@duckdb/node-api'
import { infoLog } from '../logging'
import { withStatsWrite } from './database/write-lock'

export const PAST_MODELS_FLAG = 'model_estimates_v1_filled'
/** Sessions per write turn of the one-time fill. */
const FILL_BATCH = 256

const UNNAMED = `type IN ('assistant', 'service') AND (model IS NULL OR model = '')`

/** Fills the unnamed rows matching `rows` from the answers of the session `source`
 *  (an SQL expression over the row). */
const fillModelsSql = (rows: string, source: string): string => `
  WITH unnamed AS MATERIALIZED (
    SELECT uuid, ${source} AS source, COALESCE(engine, 'claude') AS engine, timestamp::TIMESTAMP AS at
    FROM jsonl_events WHERE ${rows} AND ${UNNAMED} AND ${source} IS NOT NULL
  ), answers AS MATERIALIZED (
    SELECT session_id AS source, COALESCE(engine, 'claude') AS engine, timestamp::TIMESTAMP AS at, MAX(model) AS model
    FROM jsonl_events
    WHERE session_id IN (SELECT source FROM unnamed) AND type = 'assistant'
      AND model != '' AND model != '<synthetic>' AND NOT COALESCE(model_estimated, FALSE)
    GROUP BY ALL
  )
  UPDATE jsonl_events AS target SET model = nearest.model, model_estimated = TRUE
  FROM (
    SELECT u.uuid, COALESCE(earlier.model, later.model) AS model FROM unnamed u
    ASOF LEFT JOIN answers earlier ON earlier.source = u.source AND earlier.engine = u.engine AND u.at >= earlier.at
    ASOF LEFT JOIN answers later ON later.source = u.source AND later.engine = u.engine AND u.at <= later.at
  ) AS nearest
  WHERE target.uuid = nearest.uuid AND nearest.model IS NOT NULL
`

// Backfill model for user rows from the next assistant in the same session.
const SQL_FILL_USER_MODELS = `
  UPDATE jsonl_events AS target
  SET model = next.model
  FROM (
    SELECT uuid, first_value(
      CASE WHEN type = 'assistant' AND model != '<synthetic>' THEN model END
      IGNORE NULLS
    ) OVER (
      ORDER BY timestamp, type = 'assistant', uuid
      ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING
    ) AS model
    FROM jsonl_events
    WHERE session_id = ? AND type IN ('user', 'assistant')
  ) AS next
  WHERE target.uuid = next.uuid AND target.type = 'user'
    AND (target.model IS NULL OR target.model = '') AND next.model IS NOT NULL
`

/** Every row of a caught-up session gets its model. `write` marks the session dirty. */
export async function fillSessionModels(
  write: (sql: string, args: DuckDBValue[]) => Promise<unknown>,
  sessionId: string,
  parentSessionId: string | null,
): Promise<void> {
  await write(fillModelsSql('session_id = $1', '$2'), [sessionId, sessionId])
  if (parentSessionId) await write(fillModelsSql('session_id = $1', '$2'), [sessionId, parentSessionId])
  await write(SQL_FILL_USER_MODELS, [sessionId])
}

/** Once per database: the rows stored before estimates existed. Each batch
 *  commits its models with the sessions' refresh marks; a crash repeats only
 *  the rows still unnamed. */
export async function fillPastModelsOnce(db: DuckDBConnection): Promise<number> {
  const all = async (sql: string, args: DuckDBValue[] = []) => (await db.runAndReadAll(sql, args)).getRowObjects()
  if ((await all('SELECT 1 FROM settings WHERE key = ?', [PAST_MODELS_FLAG])).length) return 0
  const sessions = (await all(`SELECT DISTINCT session_id FROM jsonl_events WHERE ${UNNAMED}`)).map((r) =>
    String(r.session_id),
  )
  for (let i = 0; i < sessions.length; i += FILL_BATCH) {
    const batch = `session_id IN (${sessions
      .slice(i, i + FILL_BATCH)
      .map((id) => `'${id.replace(/'/g, "''")}'`)
      .join(', ')})`
    await withStatsWrite(async () => {
      await db.run('BEGIN')
      try {
        await db.run(
          `INSERT INTO stats_rollup_dirty SELECT DISTINCT session_id FROM jsonl_events WHERE ${batch} ON CONFLICT DO NOTHING`,
        )
        await db.run(fillModelsSql(batch, 'session_id'))
        await db.run(fillModelsSql(batch, 'parent_session_id'))
        await db.run('COMMIT')
      } catch (error) {
        await db.run('ROLLBACK')
        throw error
      }
    })
  }
  await withStatsWrite(() =>
    db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING', [
      PAST_MODELS_FLAG,
      new Date().toISOString(),
    ]),
  )
  if (sessions.length) infoLog('stats: models estimated for past usage', { sessions: sessions.length })
  return sessions.length
}
