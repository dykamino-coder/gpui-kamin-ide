// Dashboard read model over the stats rollup (see rollup.ts).
// Readers use the smallest level that answers: per-user totals and costs come
// from stats_user_model, rolling-window token flow from stats_user_hour,
// first/last activity and session context from stats_session_live. Only the
// legacy per-session hourly overview reads level 1. Usage belongs to the owner;
// lists and chat counts to live chats. Dirty marks follow both. The metric formulas are the ones the
// raw-event endpoints used before the rollup (user/assistant message counts,
// effective input = input + cache_read + cache_write, "session tokens" = last
// top-level context per session); only the source changed. Rolling 7d/30d
// windows start at the UTC hour containing now − N days.

import type { DuckDBConnection } from '@duckdb/node-api'
import { derivedSource, rollupReady, rollupSource } from './rollup'
import type { EngineFilter } from '../engine-filter'
import { rangeStart, type Range } from './stats-window'
export { rangeStart, type Range }
const n = (v: unknown): number => Number(v ?? 0)

const TOKEN_SUM = `(input_tokens + cache_read_tokens + cache_write_tokens)`

async function rows<T>(db: DuckDBConnection, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.runAndReadAll(sql, params as never[])).getRowObjects() as T[]
}

// ── /api/dashboard/users ────────────────────────────────────────────────

export interface UserTotalsRow {
  user_name: string
  user_inputs: number
  input_uncached: number
  output_tokens: number
  cache_read: number
  cache_creation: number
  first_seen: string | null
  last_seen: string | null
  context_tokens: number
  tokens_7d: number
  tokens_30d: number
}

export async function userTotals(
  db: DuckDBConnection,
  now = Date.now(),
  engine: EngineFilter = null,
): Promise<UserTotalsRow[]> {
  const raw = await rows<Record<string, unknown>>(
    db,
    `WITH t AS (SELECT u, SUM(user_msgs) AS user_inputs, SUM(input_tokens) AS input_uncached,
        SUM(output_tokens) AS output_tokens, SUM(cache_read_tokens) AS cache_read,
        SUM(cache_write_tokens) AS cache_creation
        FROM ${derivedSource('stats_user_model', engine)} WHERE u != '' GROUP BY u),
      s AS (SELECT u, MIN(first_ts) AS first_seen, MAX(last_ts) AS last_seen, SUM(ctx) AS context_tokens
        FROM ${derivedSource('stats_session_live', engine)} WHERE u != '' GROUP BY u),
      w AS (SELECT u, SUM(CASE WHEN hour >= ?::TIMESTAMP THEN tk + ot ELSE 0 END) AS tokens_7d,
        SUM(tk + ot) AS tokens_30d
        FROM ${derivedSource('stats_user_hour', engine)} WHERE u != '' AND hour >= ?::TIMESTAMP GROUP BY u)
    SELECT t.*, t.u AS user_name, s.first_seen, s.last_seen, s.context_tokens,
      COALESCE(w.tokens_7d, 0) AS tokens_7d, COALESCE(w.tokens_30d, 0) AS tokens_30d
    FROM t LEFT JOIN s ON s.u = t.u LEFT JOIN w ON w.u = t.u`,
    [rangeStart('7d', now), rangeStart('30d', now)],
  )
  return raw.map((r) => ({
    user_name: String(r.user_name),
    user_inputs: n(r.user_inputs),
    input_uncached: n(r.input_uncached),
    output_tokens: n(r.output_tokens),
    cache_read: n(r.cache_read),
    cache_creation: n(r.cache_creation),
    first_seen: (r.first_seen as string | null) ?? null,
    last_seen: (r.last_seen as string | null) ?? null,
    context_tokens: n(r.context_tokens),
    tokens_7d: n(r.tokens_7d),
    tokens_30d: n(r.tokens_30d),
  }))
}

export interface UserCostRow {
  user_name: string
  model: string
  long_prompt: boolean
  engine: string
  long_context: boolean
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cache_write_1h_tokens: number
  estimated_tokens: number
}

export async function userCostRows(db: DuckDBConnection, engine: EngineFilter = null): Promise<UserCostRow[]> {
  const raw = await rows<Record<string, unknown>>(
    db,
    `SELECT u AS user_name, model, engine, long_prompt, long_context, input_tokens, output_tokens, cache_read_tokens,
      cache_write_tokens, cache_write_1h_tokens, estimated_tokens
    FROM ${derivedSource('stats_user_model', engine)} WHERE u != ''
      AND input_tokens + output_tokens + cache_read_tokens + cache_write_tokens > 0`,
  )
  return raw.map((r) => ({
    user_name: String(r.user_name),
    model: String(r.model),
    long_prompt: Boolean(r.long_prompt),
    engine: String(r.engine),
    long_context: Boolean(r.long_context),
    input_tokens: n(r.input_tokens),
    output_tokens: n(r.output_tokens),
    cache_read_tokens: n(r.cache_read_tokens),
    cache_write_tokens: n(r.cache_write_tokens),
    cache_write_1h_tokens: n(r.cache_write_1h_tokens),
    estimated_tokens: n(r.estimated_tokens),
  }))
}

// ── /api/dashboard/tokens/:user/sessions ────────────────────────────────

export interface UserSessionRow {
  session_id: string
  engines: string
  session_cwd: string | null
  session_title: string | null
  session_last_context: unknown
  session_compact_boundaries: unknown
  session_context_tokens: unknown
  started_at: string
  last_activity_at: string
  user_messages: number
  assistant_messages: number
  in_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  out_tokens: number
  model: string | null
  file_path: string | null
}

/** One page of a user's live sessions, newest first, from stats_session_live
 *  (its `u` index serves the bare lookup). `before` = `<last_ts>|<session_id>`
 *  of the previous page's last row; `total` counts every live session. */
export async function userSessionsPage(
  db: DuckDBConnection,
  user: string,
  o: { limit?: number; before?: string | null; engine?: EngineFilter } = {},
): Promise<{ rows: UserSessionRow[]; total: number }> {
  const cut = o.before ? o.before.lastIndexOf('|') : -1
  const cursor = cut > 0 ? [o.before!.slice(0, cut), o.before!.slice(cut + 1)] : null
  const raw = await rows<Record<string, unknown>>(
    db,
    `WITH s AS MATERIALIZED (SELECT * FROM ${derivedSource('stats_session_live', o.engine)} WHERE u = ?),
      live AS (
        SELECT s.*, st.cwd, st.title, st.last_context AS st_last_context, st.compact_boundaries, st.context_tokens
        FROM s JOIN session_tokens st ON st.session_id = s.session_id AND st.deleted = 0 AND st.user_name = ?
      ),
      page AS (
        SELECT * FROM live
        ${cursor ? 'WHERE last_ts < ? OR (last_ts = ? AND session_id < ?)' : ''}
        ORDER BY last_ts DESC, session_id DESC ${o.limit ? `LIMIT ${Math.floor(o.limit)}` : ''}
      ),
      files AS (
        SELECT regexp_extract(file_path, '/([^/]+)\\.jsonl$', 1) AS session_id, MIN(file_path) AS file_path
        FROM jsonl_offsets WHERE file_path LIKE '%.jsonl' GROUP BY 1
      )
    SELECT p.session_id, p.engines, p.cwd AS session_cwd, p.title AS session_title, p.st_last_context AS session_last_context,
      p.compact_boundaries AS session_compact_boundaries, ${o.engine ? 'p.ctx' : 'p.context_tokens'} AS session_context_tokens,
      p.first_ts AS started_at, p.last_ts AS last_activity_at, p.user_msgs AS user_messages,
      p.assistant_msgs AS assistant_messages, p.input_tokens AS in_tokens, p.cache_read_tokens,
      p.cache_write_tokens, p.output_tokens AS out_tokens, p.model, f.file_path,
      (SELECT COUNT(*) FROM live) AS total
    FROM page p LEFT JOIN files f ON f.session_id = p.session_id
    ORDER BY p.last_ts DESC, p.session_id DESC`,
    [user, user, ...(cursor ? [cursor[0], cursor[0], cursor[1]] : [])],
  )
  // An empty page past the end still reports the full count.
  const total =
    raw.length || !cursor
      ? n(raw[0]?.total)
      : n(
          (
            await rows<{ c: unknown }>(
              db,
              `SELECT COUNT(*) AS c FROM ${derivedSource('stats_session_live', o.engine)} s
              JOIN session_tokens st ON st.session_id = s.session_id AND st.deleted = 0 AND st.user_name = ?
              WHERE s.u = ?`,
              [user, user],
            )
          )[0]?.c,
        )
  return {
    total,
    rows: raw.map((r) => ({
      ...(r as unknown as UserSessionRow),
      user_messages: n(r.user_messages),
      assistant_messages: n(r.assistant_messages),
      in_tokens: n(r.in_tokens),
      cache_read_tokens: n(r.cache_read_tokens),
      cache_write_tokens: n(r.cache_write_tokens),
      out_tokens: n(r.out_tokens),
      file_path: (r.file_path as string | null) ?? null,
    })),
  }
}

// ── /api/dashboard/stats/overview (single user or all) ──────────────────

export async function legacyOverview(
  db: DuckDBConnection,
  o: {
    range: Range
    tokenId: string | null
    compact: boolean
    tzOffsetMin: number
    engine?: EngineFilter
    now?: number
  },
): Promise<Record<string, unknown>> {
  const since = rangeStart(o.range, o.now)
  const own = o.tokenId ? 'AND u = ?' : ''
  const ownP = o.tokenId ? [o.tokenId] : []
  const win = since ? `AND bucket >= TIMESTAMP '${since}'` : ''
  const engine = o.engine ?? null
  const l1 = `${rollupSource(engine)} WHERE u IS NOT NULL ${win} ${own}`

  // Counters and models: the small levels whenever they can answer (all-time,
  // or once built: windows are hour-aligned). Level 1 only for the per-session
  // hourly breakdown of the non-compact answer.
  const small = !engine && (!since || rollupReady())
  const uh = `${derivedSource('stats_user_hour')} WHERE TRUE ${since ? `AND hour >= TIMESTAMP '${since}'` : ''} ${own}`
  const counters = !small
    ? (
        await rows<Record<string, unknown>>(
          db,
          `SELECT COUNT(DISTINCT sid) FILTER (WHERE live) AS sessions, SUM(user_msgs) AS user_messages,
            SUM(assistant_msgs) AS assistant_messages FROM ${l1}`,
          ownP,
        )
      )[0]
    : (
        await rows<Record<string, unknown>>(
          db,
          `SELECT (SELECT COUNT(*) FROM ${derivedSource('stats_session_live')}
              WHERE TRUE ${since ? `AND last_hour >= TIMESTAMP '${since}'` : ''} ${own}) AS sessions,
            SUM(user_msgs) AS user_messages, SUM(assistant_msgs) AS assistant_messages
          FROM ${since ? uh : `${derivedSource('stats_user_model')} WHERE TRUE ${own}`}`,
          [...ownP, ...ownP],
        )
      )[0]
  const [ctx] = await rows<{ total: unknown }>(
    db,
    `SELECT SUM(ctx) AS total FROM ${derivedSource('stats_session_live', engine)} WHERE ctx IS NOT NULL ${own}`,
    ownP,
  )
  const splits = await engineRollupStats(db, { range: o.range, subject: o.tokenId ?? '*', engine, now: o.now })
  const models = splits[o.tokenId ?? '*']?.models ?? []
  // Compact (heatmap) answer in a whole-hour offset: per-(user, hour) level.
  const compactSmall = !engine && o.compact && rollupReady() && o.tzOffsetMin % 60 === 0
  const hourly = await rows<Record<string, unknown>>(
    db,
    compactSmall
      ? `SELECT strftime(hour, '%Y-%m-%dT%H') AS utc_hour, NULLIF(model, '') AS model, '' AS session_id,
          SUM(user_msgs) AS user_msgs, SUM(assistant_msgs) AS assistant_msgs, SUM(tk) AS model_tokens
        FROM ${uh} GROUP BY hour, model ORDER BY utc_hour`
      : `SELECT strftime(bucket, '%Y-%m-%dT%H') AS utc_hour, model,
          ${o.compact ? '' : `CASE WHEN live THEN session_id ELSE '' END AS session_id,`}
          SUM(user_msgs) AS user_msgs, SUM(assistant_msgs) AS assistant_msgs, SUM(${TOKEN_SUM}) AS model_tokens
        FROM ${l1} GROUP BY ALL ORDER BY utc_hour`,
    ownP,
  )
  let dailySessions: Array<{ date: string; sessions: number }> | undefined
  if (o.compact) {
    // Distinct sessions per local day from the gap histogram (rollup.ts): a
    // session counts at hour h iff its previous active hour is before the day
    // (or window) start.
    const sinceTs = since ? `TIMESTAMP '${since}'` : `TIMESTAMP '1970-01-01'`
    const daily = await rows<Record<string, unknown>>(
      db,
      compactSmall
        ? `WITH span AS (SELECT COALESCE(MIN(hour), TIMESTAMP '2000-01-01') AS lo,
              COALESCE(MAX(hour), TIMESTAMP '2000-01-01') AS hi FROM stats_user_hour),
            tzm AS (
              SELECT hour, d, date_diff('hour', GREATEST(MIN(hour) OVER (PARTITION BY d), ${sinceTs}), hour) AS off
              FROM (SELECT range AS hour, CAST(range - to_minutes(CAST(? AS BIGINT)) AS DATE) AS d
                FROM range((SELECT lo FROM span), (SELECT hi FROM span) + INTERVAL 1 HOUR, INTERVAL 1 HOUR))
            )
          SELECT strftime(t.d, '%Y-%m-%d') AS local_day, SUM(x.n) FILTER (WHERE x.g > t.off) AS sessions
          FROM stats_user_hour_sessions x JOIN tzm t ON t.hour = x.hour
          WHERE TRUE ${since ? `AND x.hour >= ${sinceTs}` : ''} ${own.replace('u =', 'x.u =')}
          GROUP BY t.d ORDER BY t.d`
        : `SELECT strftime(bucket - to_minutes(CAST(? AS BIGINT)), '%Y-%m-%d') AS local_day,
            COUNT(DISTINCT sid) FILTER (WHERE live) AS sessions FROM ${l1} GROUP BY local_day ORDER BY local_day`,
      [o.tzOffsetMin, ...ownP],
    )
    dailySessions = daily.map((r) => ({ date: String(r.local_day), sessions: n(r.sessions) }))
  }
  return {
    range: o.range,
    engine: engine ?? 'all',
    engines: splits[o.tokenId ?? '*']?.engines ?? {},
    sessions: n(counters?.sessions),
    userMessages: n(counters?.user_messages),
    assistantMessages: n(counters?.assistant_messages),
    totalTokens: n(ctx?.total),
    favoriteModel: models[0]?.name ?? null,
    models,
    hourly: hourly.map((r) => ({
      utcHour: String(r.utc_hour),
      model: (r.model as string | null) ?? null,
      ...(o.compact ? {} : { sessionId: r.session_id }),
      userMessages: n(r.user_msgs),
      assistantMessages: n(r.assistant_msgs),
      tokens: n(r.model_tokens),
    })),
    ...(dailySessions ? { dailySessions } : {}),
  }
}

export interface EngineStats {
  sessions: number
  userMessages: number
  assistantMessages: number
  inTokens: number
  outTokens: number
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number }
}
export interface EngineRollupStats {
  engines: Record<string, EngineStats>
  models: Array<{ name: string; engine: string; in: number; out: number; pct: number }>
}

/** One aggregate pass for the whole roster/grid. Mixed-engine sessions count
 *  in both engine groups; the page's overall session count remains distinct. */
export async function engineRollupStats(
  db: DuckDBConnection,
  o: { range?: Range; subject?: string | null; engine?: EngineFilter; now?: number; rosterOnly?: boolean } = {},
): Promise<Record<string, EngineRollupStats>> {
  const since = rangeStart(o.range ?? 'all', o.now)
  const subject = o.subject
  const own = subject && subject !== '*' ? 'AND u = ?' : ''
  const params = own ? [subject] : []
  const src = `${rollupSource(o.engine)} WHERE u IS NOT NULL ${own} ${since ? `AND bucket >= TIMESTAMP '${since}'` : ''}`
  const out: Record<string, EngineRollupStats> = Object.create(null)
  const get = (r: Record<string, unknown>) => {
    const k = Number(r.g) === 1 ? '*' : String(r.u)
    return (out[k] ??= { engines: {}, models: [] })
  }
  const page = !subject && !o.rosterOnly
  const who = page ? 'GROUPING(u) AS g, u' : subject === '*' ? '1 AS g, NULL AS u' : '0 AS g, u'
  const group = (keys: string) =>
    page ? `GROUPING SETS ((u, ${keys}), (${keys}))` : subject === '*' ? keys : 'u, ' + keys
  const raw = await rows<Record<string, unknown>>(
    db,
    `SELECT ${who}, engine,
      COUNT(DISTINCT sid) FILTER (WHERE live) AS sessions, SUM(user_msgs) AS um, SUM(assistant_msgs) AS am,
      SUM(input_tokens) AS it, SUM(output_tokens) AS ot, SUM(cache_read_tokens) AS cr, SUM(cache_write_tokens) AS cw
    FROM ${src} GROUP BY ${group('engine')}`,
    params,
  )
  for (const r of raw)
    get(r).engines[String(r.engine)] = {
      sessions: n(r.sessions),
      userMessages: n(r.um),
      assistantMessages: n(r.am),
      inTokens: n(r.it) + n(r.cr) + n(r.cw),
      outTokens: n(r.ot),
      tokens: { input: n(r.it), output: n(r.ot), cacheRead: n(r.cr), cacheCreation: n(r.cw) },
    }
  if (o.rosterOnly) return out
  const modelSource = since ? src : `${derivedSource('stats_user_model', o.engine)} WHERE TRUE ${own}`
  const models = await rows<Record<string, unknown>>(
    db,
    `SELECT ${who}, model, engine,
      SUM(${TOKEN_SUM}) AS it, SUM(output_tokens) AS ot
    FROM (SELECT * FROM ${modelSource}) WHERE model IS NOT NULL AND model != ''
    GROUP BY ${group('model, engine')} HAVING SUM(assistant_msgs) > 0 OR it + ot > 0 ORDER BY (it + ot) DESC, model, engine`,
    params,
  )
  for (const r of models)
    get(r).models.push({ name: String(r.model), engine: String(r.engine), in: n(r.it), out: n(r.ot), pct: 0 })
  for (const v of Object.values(out)) {
    const total = v.models.reduce((s, m) => s + m.in + m.out, 0)
    for (const m of v.models) m.pct = total ? ((m.in + m.out) / total) * 100 : 0
  }
  return out
}
