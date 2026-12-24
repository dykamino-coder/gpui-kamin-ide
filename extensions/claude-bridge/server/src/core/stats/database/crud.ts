import { warnLog } from '../../logging'
// ============================================================================
// Database CRUD — insert, update, delete, query operations
// ============================================================================

import type { DuckDBValue } from '@duckdb/node-api'
import type { RequestLogEntry, RequestFilter } from '../types'
import { getDb } from './lifecycle'
import { withStatsWrite } from './write-lock'

// ---------------------------------------------------------------------------
// Row <-> Entry mapping
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Insert / Update
// ---------------------------------------------------------------------------

export async function insertRequest(entry: RequestLogEntry): Promise<void> {
  const d = await getDb()
  // INSERT OR REPLACE (SQLite) → ON CONFLICT (id) DO UPDATE (DuckDB)
  await d.run(
    `
    INSERT INTO requests
      (id, timestamp, endpoint, method, model, plugin_id, user_name,
       duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
       tools_used, status, status_code, error, request_body, response_text,
       is_user_request, user_message, session_key, client_task_id, raw_headers)
    VALUES
      (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      timestamp = excluded.timestamp,
      endpoint = excluded.endpoint,
      method = excluded.method,
      model = excluded.model,
      plugin_id = excluded.plugin_id,
      user_name = excluded.user_name,
      duration_ms = excluded.duration_ms,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      cache_read_tokens = excluded.cache_read_tokens,
      cache_write_tokens = excluded.cache_write_tokens,
      tools_used = excluded.tools_used,
      status = excluded.status,
      status_code = excluded.status_code,
      error = excluded.error,
      request_body = excluded.request_body,
      response_text = excluded.response_text,
      is_user_request = excluded.is_user_request,
      user_message = excluded.user_message,
      session_key = excluded.session_key,
      client_task_id = excluded.client_task_id,
      raw_headers = excluded.raw_headers
    `,
    [
      entry.id,
      entry.timestamp instanceof Date ? entry.timestamp.toISOString() : String(entry.timestamp),
      entry.endpoint,
      entry.method,
      entry.model,
      entry.pluginId,
      entry.userName ?? null,
      entry.durationMs,
      entry.inputTokens,
      entry.outputTokens,
      entry.cacheReadTokens ?? 0,
      entry.cacheWriteTokens ?? 0,
      JSON.stringify(entry.toolsUsed),
      entry.status,
      entry.statusCode,
      entry.error ?? null,
      entry.requestBody ? JSON.stringify(entry.requestBody) : null,
      entry.responseText ?? null,
      entry.isUserRequest ? 1 : 0,
      entry.userMessage ?? null,
      entry.sessionKey ?? null,
      entry.clientTaskId ?? null,
      entry.rawHeaders ? JSON.stringify(entry.rawHeaders) : null,
    ],
  )
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Counters (persistent key-value store for global counters like webSearches)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Delete / Prune
// ---------------------------------------------------------------------------

/** Delete requests matching a filter. Returns number of deleted rows. */
export async function deleteRequestsByFilter(filter: RequestFilter): Promise<number> {
  const d = await getDb()
  const wheres: string[] = []
  const values: DuckDBValue[] = []

  if (filter.endpoint) {
    wheres.push('endpoint = ?')
    values.push(filter.endpoint)
  }
  if (filter.pluginId) {
    wheres.push('plugin_id = ?')
    values.push(filter.pluginId)
  }
  if (filter.userName) {
    wheres.push('user_name = ?')
    values.push(filter.userName)
  }
  if (filter.status) {
    wheres.push('status = ?')
    values.push(filter.status)
  }
  if (filter.isUserRequest !== undefined) {
    wheres.push('is_user_request = ?')
    values.push(filter.isUserRequest ? 1 : 0)
  }
  if (filter.sessionKey) {
    wheres.push('session_key = ?')
    values.push(filter.sessionKey)
  }

  if (wheres.length === 0) return 0 // Safety: refuse to delete everything without a filter

  const whereClause = wheres.join(' AND ')
  const cntRow = (
    await d.runAndReadAll(`SELECT COUNT(*) AS n FROM requests WHERE ${whereClause}`, values)
  ).getRowObjects()[0]
  const cnt = Number(cntRow?.n ?? 0)
  if (cnt === 0) return 0
  await d.run(`DELETE FROM requests WHERE ${whereClause}`, values)
  return cnt
}

/** Remove one user's rows from the telemetry older versions stored. Counts are
 *  taken before the delete: the caller reports what really went away. */
export async function clearTelemetryForUser(userName: string): Promise<{ events: number; metrics: number }> {
  const d = await getDb()
  const clear = async (table: 'otel_events' | 'otel_metrics'): Promise<number> => {
    const sql = `FROM ${table} WHERE user_name = ?`
    const [row] = (await d.runAndReadAll(`SELECT COUNT(*) AS n ${sql}`, [userName])).getRowObjects()
    await d.run(`DELETE ${sql}`, [userName])
    return Number(row?.n ?? 0)
  }
  return { metrics: await clear('otel_metrics'), events: await clear('otel_events') }
}

/** The request history the dashboard's "clear all" empties: the prompt log and
 *  the CLI telemetry older versions stored. Nothing else. */
export const HISTORY_TABLES = ['requests', 'otel_metrics', 'otel_events'] as const

/** Clear the whole request history in one transaction. Only tables the
 *  current schema has are touched (it dropped the legacy `counters`, whose
 *  DELETE used to fail after `requests` was already gone), and any failure
 *  rolls back every table: no partial clear. */
export async function clearAll(): Promise<void> {
  const d = await getDb()
  await withStatsWrite(
    async () => {
      const present = new Set(
        (await d.runAndReadAll(`SELECT table_name FROM duckdb_tables() WHERE schema_name = 'main'`))
          .getRowObjects()
          .map((row) => String((row as Record<string, unknown>).table_name)),
      )
      await d.run('BEGIN')
      try {
        for (const table of HISTORY_TABLES) if (present.has(table)) await d.run(`DELETE FROM ${table}`)
        await d.run('COMMIT')
      } catch (err) {
        await d.run('ROLLBACK').catch((error) => warnLog('[stats] clear-all rollback failed', { error: String(error) }))
        throw err
      }
    },
    { label: 'clear all history' },
  )
}
