import type { Hono } from 'hono'
import { ADMIN_ENGINES } from '../../engine/engines'
import { nullableEngineClause, parseEngineFilter } from '../../stats/engine-filter'
import { denyApiToken } from '../authz'

export function registerErrorStatsRoutes(api: Hono): void {
  // ── GET /api/dashboard/errors/count — total + last 24h count
  api.get('/api/dashboard/errors/count', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const { getDb } = await import('../../stats/database/lifecycle')
    const db = await getDb()
    const since = new Date(Date.now() - 86_400_000).toISOString()
    const engine = parseEngineFilter(c.req.query('engine'))
    const rows = (
      await db.runAndReadAll(
        `SELECT
         COALESCE(engine, 'claude') AS engine,
         COUNT(*) AS total,
         SUM(CASE WHEN timestamp >= ? THEN 1 ELSE 0 END) AS last24h,
         MAX(timestamp) AS last_at
       FROM api_errors WHERE TRUE${nullableEngineClause('engine', engine)}
       GROUP BY COALESCE(engine, 'claude')`,
        [since],
      )
    ).getRowObjects()
    const byEngine: Record<string, number> = Object.fromEntries(ADMIN_ENGINES.map((e) => [e.id, 0]))
    let total = 0
    let last24h = 0
    let lastAt: string | null = null
    for (const row of rows) {
      const count = Number(row.total ?? 0)
      byEngine[String(row.engine)] = count
      total += count
      last24h += Number(row.last24h ?? 0)
      const at = row.last_at == null ? null : String(row.last_at)
      if (at && (!lastAt || at > lastAt)) lastAt = at
    }
    return c.json({ total, last24h, lastAt, byEngine })
  })

  // ── GET /api/dashboard/errors/timeseries?period=hour|day&days=N
  // Returns per-period error counts for the chart in the errors modal.
  // Same shape as /stats/timeseries but no per-user split — just count
  // bucketed by UTC hour/day so the client can re-bucket into local TZ.
  api.get('/api/dashboard/errors/timeseries', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const { getDb } = await import('../../stats/database/lifecycle')
    const db = await getDb()
    const period = (c.req.query('period') || 'day') as 'hour' | 'day'
    const days = parseInt(c.req.query('days') || '7', 10)
    const sinceIso = new Date(Date.now() - days * 86_400_000).toISOString()
    const engine = parseEngineFilter(c.req.query('engine'))
    const groupCol =
      period === 'hour'
        ? `strftime(timestamp::TIMESTAMP, '%Y-%m-%d') || ' ' || strftime(timestamp::TIMESTAMP, '%H')`
        : `strftime(timestamp::TIMESTAMP, '%Y-%m-%d')`
    const rows = (
      await db.runAndReadAll(
        `SELECT ${groupCol} AS period, COUNT(*) AS cnt,
        SUM(CASE WHEN error_type = 'ConnectionRefused' THEN 1 ELSE 0 END) AS connection_refused,
        SUM(CASE WHEN error_type LIKE '%timeout%' OR error_type LIKE '%Timeout%' THEN 1 ELSE 0 END) AS timeouts,
        SUM(CASE WHEN error_type IN ('429') OR error_type LIKE '%rate%' THEN 1 ELSE 0 END) AS rate_limited
       FROM api_errors
       WHERE timestamp >= ?${nullableEngineClause('engine', engine)}
       GROUP BY period
       ORDER BY period ASC`,
        [sinceIso],
      )
    ).getRowObjects()
    return c.json(
      rows.map((r) => ({
        period: String(r.period),
        count: Number(r.cnt ?? 0),
        connectionRefused: Number(r.connection_refused ?? 0),
        timeouts: Number(r.timeouts ?? 0),
        rateLimited: Number(r.rate_limited ?? 0),
      })),
    )
  })

  // ── GET /api/dashboard/errors/recent?limit=50 — most recent errors
  api.get('/api/dashboard/errors/recent', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const { getDb } = await import('../../stats/database/lifecycle')
    const db = await getDb()
    const limit = Math.min(500, parseInt(c.req.query('limit') || '50', 10))
    const engine = parseEngineFilter(c.req.query('engine'))
    const rows = (
      await db.runAndReadAll(
        `SELECT timestamp, session_id, user_name, error_type, url, attempt, max_attempts, retry_ms, raw,
         COALESCE(engine, 'claude') AS engine
       FROM api_errors WHERE TRUE${nullableEngineClause('engine', engine)}
       ORDER BY timestamp DESC LIMIT ?`,
        [limit],
      )
    ).getRowObjects()
    return c.json(
      rows.map((r) => ({
        timestamp: String(r.timestamp),
        sessionId: r.session_id,
        userName: r.user_name,
        engine: r.engine,
        errorType: r.error_type,
        url: r.url,
        attempt: Number(r.attempt ?? 0),
        maxAttempts: Number(r.max_attempts ?? 0),
        retryMs: Number(r.retry_ms ?? 0),
        raw: r.raw,
      })),
    )
  })
}
