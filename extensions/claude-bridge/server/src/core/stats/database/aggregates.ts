// ============================================================================
// Database Aggregates — summary statistics queries
// ============================================================================

import { getDb } from './lifecycle'
import { usageOwner } from './usage-owner'
import { lineEngine, type AccountingEngine } from '@kamin/bridge-contracts/engine-accounting'
import { engineClause, type EngineFilter } from '../engine-filter'

// ---------------------------------------------------------------------------
// Time-series aggregation for usage chart
// ---------------------------------------------------------------------------

export interface TimeSeriesPoint {
  userName: string
  /** 'claude' | 'codex' — one point per user, period and engine. */
  engine: AccountingEngine
  period: string
  requests: number
  inputTokens: number
  outputTokens: number
}

/**
 * Per-user usage timeseries — drives the dashboard UsageChart.
 *
 * Source: `jsonl_events` JOINed with `session_tokens` (deleted chats too:
 * their usage stays their owner's; a subagent's is its chat owner's) so the
 * series matches the new Stats overview model exactly (same definition
 * of session, same effective-tokens formula). Grouping is by the event's
 * `day` column (already in local time) — no date math on timestamp here.
 *
 * `requests` column counts assistant API calls (one per message_id in
 * jsonl_events). Input/output tokens use the same effectiveInputTokens /
 * output split as the progress bar.
 */
export async function getUserTimeSeries(
  granularity: 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year' = 'week',
  days = 0,
  engine: EngineFilter = null,
  range?: { start: string; end: string },
): Promise<TimeSeriesPoint[]> {
  if (days > 36500) days = 36500
  const d = await getDb()

  const sinceIso = days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString() : null

  const filters: string[] = ["(e.model IS NULL OR e.model != '<synthetic>')"]
  if (sinceIso) filters.push(`e.timestamp >= '${sinceIso}'`)
  if (range) {
    filters.push(`e.timestamp >= '${new Date(range.start).toISOString()}'`)
    filters.push(`e.timestamp < '${new Date(range.end).toISOString()}'`)
  }
  const where = `WHERE ${filters.join(' AND ')}${engineClause('e.engine', engine)}`

  // Group by UTC day or UTC day+hour using strftime — robust to whatever
  // the legacy day/hour columns hold. UsageChart on /ui then re-buckets
  // to local timezone via Date.getHours()/getDate().
  // NB: DuckDB strftime takes (timestamp, format) — argument order is
  // swapped from SQLite's (format, timestamp). Cast TEXT timestamp to
  // TIMESTAMP first.
  const groupCols =
    granularity === 'hour'
      ? `strftime(e.timestamp::TIMESTAMP, '%Y-%m-%d') || ' ' || strftime(e.timestamp::TIMESTAMP, '%H')`
      : `strftime(e.timestamp::TIMESTAMP, '%Y-%m-%d')`

  // Real new tokens per period — what was sent through the API for the
  // FIRST time:
  //   input            (uncached new user input)
  // + cache_write      (system prompt / history written to cache this
  //                     turn — i.e. NOT yet cached when first sent)
  // + output           (assistant's generated reply)
  // We deliberately exclude cache_read — that's re-reading already-
  // cached tokens, infrastructure overhead, not new content this period.
  // Dedup by message_id because CLI streams each assistant turn as N
  // JSONL entries (one per content_block_stop) sharing message.id with
  // identical usage; summing without dedup multiplies by N.
  const sql = `
    SELECT
      user_name,
      engine,
      day,
      hour,
      COUNT(*) as requests,
      SUM(input_tokens) as input_tokens,
      SUM(output_tokens) as output_tokens
    FROM (
      SELECT
        st.user_name as user_name,
        e.engine as engine,
        ${groupCols} as day,
        ${granularity === 'hour' ? "CAST(strftime(e.timestamp::TIMESTAMP, '%H') AS INTEGER) as hour," : 'NULL as hour,'}
        e.message_id as message_id,
        MAX(COALESCE(e.input_tokens,0) + COALESCE(e.cache_write_tokens,0)) as input_tokens,
        MAX(COALESCE(e.output_tokens,0)) as output_tokens
      FROM jsonl_accounting_events e
      INNER JOIN session_tokens st
        ON st.session_id = ${usageOwner('e')}
      ${where} AND e.type = 'assistant' AND e.message_id IS NOT NULL
      GROUP BY st.user_name, e.engine, day${granularity === 'hour' ? ', hour' : ''}, e.message_id
    )
    GROUP BY user_name, engine, day, hour
    ORDER BY day ASC, user_name
  `
  const rows = (await d.runAndReadAll(sql)).getRowObjects() as Array<{
    user_name: string
    engine: string
    day: string
    hour: number | null
    requests: number | bigint
    input_tokens: number | bigint
    output_tokens: number | bigint
  }>

  function periodOf(day: string, _hour: number | null): string {
    // For 'hour' the SQL `day` column already includes the hour
    // ('YYYY-MM-DD HH'), so just return it as-is.
    if (granularity === 'hour') return day
    if (granularity === 'day') return day
    const [y, m, d2] = day.split('-')
    if (granularity === 'month') return `${y}-${m}`
    if (granularity === 'year') return y!
    if (granularity === 'quarter') {
      const q = Math.floor((parseInt(m!, 10) - 1) / 3) + 1
      return `${y}-Q${q}`
    }
    const date = new Date(`${y}-${m}-${d2}T00:00:00`)
    const onejan = new Date(date.getFullYear(), 0, 1)
    const week = Math.ceil(((date.getTime() - onejan.getTime()) / 86_400_000 + onejan.getDay() + 1) / 7)
    return `${y}-${String(week).padStart(2, '0')}`
  }

  const bucket = new Map<string, TimeSeriesPoint>()
  for (const r of rows) {
    const hourNum = r.hour === null || r.hour === undefined ? null : Number(r.hour)
    const period = periodOf(String(r.day), hourNum)
    const rowEngine = lineEngine(r)
    const key = `${r.user_name}|${rowEngine}|${period}`
    const existing = bucket.get(key)
    const reqN = Number(r.requests ?? 0)
    const inN = Number(r.input_tokens ?? 0)
    const outN = Number(r.output_tokens ?? 0)
    if (existing) {
      existing.requests += reqN
      existing.inputTokens += inN
      existing.outputTokens += outN
    } else {
      bucket.set(key, {
        userName: r.user_name,
        engine: rowEngine,
        period,
        requests: reqN,
        inputTokens: inN,
        outputTokens: outN,
      })
    }
  }
  return Array.from(bucket.values()).sort((a, b) =>
    a.period === b.period ? a.userName.localeCompare(b.userName) : a.period.localeCompare(b.period),
  )
}
