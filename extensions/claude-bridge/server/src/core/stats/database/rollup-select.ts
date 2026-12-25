// The SQL of the stats rollup (rollup.ts keeps it current): what each level holds.
//
// Level 1, `stats_rollup`: one row per (session, UTC 15-minute bucket, model,
// engine, price flags) with the additive counters every dashboard metric
// is built from, plus the usage's owner `u` (usage-owner.ts; NULL: nobody's)
// and `live`: a deleted chat leaves lists, counts and context, never the spend.
// 15 minutes is the coarsest UTC grain that maps onto every real time-zone offset.
//
// Level 2/3 are what the dashboard actually reads, sized by users × time, not
// by sessions or raw events:
//   stats_session_live        one row per live session (first/last, context)
//   stats_user_model          per (owner, model, long-prompt) totals (roster, cost)
//   stats_user_hour           per (owner, UTC hour, model) counters (cards)
//   stats_user_hour_sessions  per (owner, UTC hour, g): live sessions active in that
//                             hour whose previous active hour is g hours back
//                             (g = 26: none that recent). A session counts on a
//                             local day D at hour h iff g > hours since D began,
//                             which gives exact distinct sessions per local day
//                             in any whole-hour zone without a session axis.

import { OPENAI_LONG_CONTEXT_TOKENS } from '@kamin/bridge-contracts/openai-pricing'
import { accountingEventsSelect, type IndexedFilter } from './accounting-schema'
import { usageOwner } from './usage-owner'

/** g value for "no earlier active hour within a day's reach" (> any day length). */
export const NO_RECENT_HOUR = 26

const ctx = `COALESCE(e.input_tokens,0) + COALESCE(e.cache_read_tokens,0) + COALESCE(e.cache_write_tokens,0)`
const topLevelAssistant = `e.type = 'assistant' AND COALESCE(e.is_subagent,0) = 0`

/** Level-1 rows for the sessions matching `filter` (predicate on `session_id`);
 *  `indexed` for a short session list (see accountingEventsSelect). */
export function rollupSelect(filter = 'TRUE', indexed?: IndexedFilter): string {
  return `
    SELECT e.session_id, hash(e.session_id) AS sid,
      CASE WHEN st.session_id IS NULL THEN NULL ELSE COALESCE(st.user_name, '') END AS u,
      COALESCE(st.deleted = 0, FALSE) AND e.parent_session_id IS NULL AS live,
      COALESCE(e.parent_session_id, e.session_id) AS session_key,
      CAST(COALESCE(e.is_subagent, 0) AS INTEGER) AS is_subagent,
      time_bucket(INTERVAL 15 MINUTE, e.timestamp::TIMESTAMP) AS bucket,
      e.model AS model,
      e.engine AS engine,
      (${ctx} > 100000) AS long_prompt,
      (${ctx} > ${OPENAI_LONG_CONTEXT_TOKENS}) AS long_context, e.fast AS fast,
      COUNT(*) AS events,
      SUM(CASE WHEN e.type = 'user' AND COALESCE(e.is_subagent,0) = 0 THEN 1 ELSE 0 END) AS user_msgs,
      SUM(CASE WHEN ${topLevelAssistant} THEN 1 ELSE 0 END) AS assistant_msgs,
      SUM(CASE WHEN e.type IN ('assistant', 'service') THEN COALESCE(e.input_tokens,0) ELSE 0 END) AS input_tokens,
      SUM(CASE WHEN e.type IN ('assistant', 'service') THEN COALESCE(e.output_tokens,0) ELSE 0 END) AS output_tokens,
      SUM(CASE WHEN e.type IN ('assistant', 'service') THEN COALESCE(e.cache_read_tokens,0) ELSE 0 END) AS cache_read_tokens,
      SUM(CASE WHEN e.type IN ('assistant', 'service') THEN COALESCE(e.cache_write_tokens,0) ELSE 0 END) AS cache_write_tokens,
      SUM(CASE WHEN e.type IN ('assistant', 'service') THEN COALESCE(e.cache_write_1h_tokens,0) ELSE 0 END) AS cache_write_1h_tokens,
      SUM(CASE WHEN e.model_estimated THEN ${ctx} + COALESCE(e.output_tokens,0) ELSE 0 END) AS estimated_tokens,
      MIN(e.timestamp) AS first_ts, MAX(e.timestamp) AS last_ts,
      arg_max(${ctx}, {'t': e.timestamp, 'u': e.uuid}) FILTER (WHERE ${topLevelAssistant}) AS last_ctx,
      MAX({'t': e.timestamp, 'u': e.uuid}) FILTER (WHERE ${topLevelAssistant}) AS last_ctx_key
    FROM (${accountingEventsSelect(filter, indexed)}) e
    LEFT JOIN session_tokens st ON st.session_id = ${usageOwner('e')}
    WHERE (e.model IS NULL OR e.model != '<synthetic>')
    GROUP BY ALL`
}

export const COLUMNS = `session_id, sid, u, live, session_key, is_subagent, bucket, model, engine, long_prompt, long_context, fast, events, user_msgs,
  assistant_msgs, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens,
  estimated_tokens, first_ts, last_ts, last_ctx, last_ctx_key`

// ── Derived levels: each is a pure function of level-1 rows ─────────────
// `src` is a relation of level-1 rows; only sessions with an owner row (u IS NOT NULL) count.

/** Per-session counters of the user's sessions list. */
export const SESSION_SUMS = [
  'user_msgs',
  'assistant_msgs',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
]
/** One row per session; `model` = model of its last top-level assistant turn. */
export function sessionLiveSelect(src: string): string {
  return `SELECT ANY_VALUE(session_id) AS session_id, sid, ANY_VALUE(u) AS u, MIN(first_ts) AS first_ts, MAX(last_ts) AS last_ts,
      date_trunc('hour', MAX(bucket)) AS last_hour, arg_max(last_ctx, last_ctx_key) AS ctx,
      string_agg(DISTINCT engine, ',' ORDER BY engine) AS engines,
      ${SESSION_SUMS.map((c) => `SUM(${c}) AS ${c}`).join(', ')},
      -- last_ctx_key = the group's last top-level assistant row (tool rows carry a model too).
      arg_max(model, last_ctx_key) FILTER (WHERE last_ctx_key IS NOT NULL AND model IS NOT NULL AND model != '') AS model
    FROM ${src} WHERE live GROUP BY sid`
}

export const USER_MODEL_SUMS = [
  'events',
  'user_msgs',
  'assistant_msgs',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'cache_write_1h_tokens',
  'estimated_tokens',
]
function userModelSelect(src: string, sign = 1): string {
  return `SELECT u, COALESCE(model, '') AS model, engine, long_prompt, long_context, fast,
      ${USER_MODEL_SUMS.map((c) => `${sign} * SUM(${c}) AS ${c}`).join(', ')}
    FROM ${src} WHERE u IS NOT NULL GROUP BY ALL`
}

export const USER_HOUR_SUMS = ['events', 'user_msgs', 'assistant_msgs', 'tk', 'ot']
function userHourSelect(src: string, sign = 1): string {
  return `SELECT u, date_trunc('hour', bucket) AS hour, COALESCE(model, '') AS model,
      ${sign} * SUM(events) AS events, ${sign} * SUM(user_msgs) AS user_msgs, ${sign} * SUM(assistant_msgs) AS assistant_msgs,
      ${sign} * SUM(input_tokens + cache_read_tokens + cache_write_tokens) AS tk, ${sign} * SUM(output_tokens) AS ot
    FROM ${src} WHERE u IS NOT NULL GROUP BY ALL`
}

function userHourSessionsSelect(src: string, sign = 1): string {
  return `SELECT u, hour, g, ${sign} * COUNT(*) AS n FROM (
      SELECT u, hour, CAST(LEAST(COALESCE(date_diff('hour', lag(hour) OVER (PARTITION BY sid ORDER BY hour), hour),
        ${NO_RECENT_HOUR}), ${NO_RECENT_HOUR}) AS INTEGER) AS g
      FROM (SELECT DISTINCT sid, u, date_trunc('hour', bucket) AS hour FROM ${src} WHERE live)
    ) GROUP BY ALL`
}

export const DERIVED = {
  stats_user_model: {
    keys: 'u, model, engine, long_prompt, long_context, fast',
    sums: USER_MODEL_SUMS,
    select: userModelSelect,
  },
  stats_user_hour: { keys: 'u, hour, model', sums: USER_HOUR_SUMS, select: userHourSelect },
  stats_user_hour_sessions: { keys: 'u, hour, g', sums: ['n'], select: userHourSessionsSelect },
} as const
