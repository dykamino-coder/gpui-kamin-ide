// Dashboard usage statistics endpoints

import type { Hono } from 'hono'
import { getAllSessions } from '../../pty/session-manager'
import { getUserTimeSeries } from '../../stats/database/aggregates'
import type { CardData } from '../../stats/database/cards-overview'
import { clearRevisionCaches, createRevisionCache } from '../../stats/database/revision-cache'
import { rollupReady, rollupRevision } from '../../stats/database/rollup-source'
import { cardWindow, cardZone, zoneOffset } from '../../stats/database/stats-window'
import { parseEngineFilter } from '../../stats/engine-filter'
import { apiUserName, denyApiToken } from '../authz'
import { registerErrorStatsRoutes } from './error-stats'
import { registerHistoryDeleteRoutes } from './history-delete'
import { registerSessionDeleteRoute } from './session-delete'
import { registerSessionJsonlRoutes } from './session-jsonl'
import { registerSessionListRoute } from './session-list'
import { rollupBuilding, sweepThrottled } from './stats-freshness'
import { userUsage } from './user-usage'

// Coalesce concurrent cold reads and bound both caches, including arbitrary
// chart ranges. After 30 seconds wait for a new result on these routes.
const dashboardCache = { max: 128, maxStaleMs: 0, ttlMs: 30_000 }
const timeseriesCache = createRevisionCache<Awaited<ReturnType<typeof getUserTimeSeries>>>(dashboardCache)
const overviewCache = createRevisionCache<Record<string, unknown>>(dashboardCache)

// Batched user cards: served stale-while-revalidate across rollup revisions.
const cardsCache = createRevisionCache<Record<string, CardData>>({ max: dashboardCache.max, maxStaleMs: 60_000 })

/** Bench/test hook: drop cached overview answers. */
export function clearOverviewCache(): void {
  clearRevisionCaches()
}

export function registerStatsRoutes(api: Hono): void {
  // GET /api/dashboard/stats -- usage from the stats rollup. Admin-only: returns every
  // user's session cwd (absolute paths) + per-user token/model breakdown.
  api.get('/api/dashboard/stats', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    // Build session summary from PTY session manager
    const ptySessions = getAllSessions()
    const sessions = ptySessions.map((s) => ({
      id: s.id,
      userName: s.userName,
      cwd: s.cwd,
      state: s.state,
      createdAt: s.createdAt.toISOString(),
      lastActivityAt: s.lastActivityAt.toISOString(),
      mcpCallCount: s.mcpCallCount,
      inputCount: s.inputCount,
    }))

    const { getDb } = await import('../../stats/database/lifecycle')
    const { errors, ...usage } = await userUsage(await getDb())

    return c.json({
      // Base Stats fields
      requests: Object.values(usage.userRequests).reduce((sum, n) => sum + n, 0),
      errors,
      webSearches: 0,
      startedAt: new Date().toISOString(),
      lastRequestAt: null,
      lastResponse: null,

      // ExtendedStats fields
      ...usage,
      requestLog: [],
      lastRequestTimes: {},

      sessions,
    })
  })

  // GET /api/dashboard/stats/timeseries -- user usage over time
  // (jsonl_events × session_tokens, deleted=0). The background sweeper
  // (`startJsonlSweeper`) keeps DuckDB hot every 5 min; we fire one
  // extra catch-up sweep in the background on each request but do NOT
  // block the response on it. A small in-memory result cache (~30s)
  // smooths out tab refreshes — the chart never needs to be second-by-
  // second precise.
  api.get('/api/dashboard/stats/timeseries', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    sweepThrottled()
    const period = (c.req.query('period') || 'day') as 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year'
    const days = parseInt(c.req.query('days') || '0', 10)
    const engine = parseEngineFilter(c.req.query('engine'))
    const key = JSON.stringify([period, days, engine])
    const hit = await timeseriesCache.get(key, '', () => getUserTimeSeries(period, days, engine))
    return c.json(hit.data)
  })

  // GET /api/dashboard/stats/overview?range=all|30d|7d&token=<userName>
  //
  // Returns raw, UTC-honest data; the client groups by local timezone to
  // compute heatmap, peakHour, streaks, daily timeseries.
  //
  // Two aggregation modes:
  //  - legacy (no `agg` param): hourly buckets per (hour × model × session).
  //    Kept for the legacy standalone Electron client. On busy multi-user servers the
  //    per-session split multiplied the payload into the megabytes and the
  //    Stats panel never finished loading.
  //  - `agg=hm&tz=<getTimezoneOffset() minutes>`: buckets per (hour × model)
  //    only, plus a tiny `dailySessions` array with the EXACT per-local-day
  //    distinct session count (the sole thing the client used sessionId for).
  //    Payload shrinks by the session factor; tz is used ONLY for that one
  //    day-bucketed distinct count.
  //
  // Token formula matches the per-session progress bar:
  //   effectiveInputTokens = input + cache_read + cache_write  (no output)
  api.get('/api/dashboard/stats/overview', async (c) => {
    const { getDb } = await import('../../stats/database/lifecycle')
    sweepThrottled()
    const building = rollupBuilding()
    if (building) {
      c.header('Retry-After', '5')
      return c.json({ error: `Statistics are being prepared (${building.pct}%)`, building }, 503)
    }

    const range = (c.req.query('range') || 'all') as 'all' | '30d' | '7d'
    // API-token callers are pinned to their own userName by the auth
    // middleware; admin/session callers may pass ?token to slice by user.
    const ownName = apiUserName(c)
    const tokenId = ownName || c.req.query('token') || null
    const compact = c.req.query('agg') === 'hm'
    // JS getTimezoneOffset() semantics: UTC − local, minutes. Clamped to
    // the real-world range so the interpolated INTERVAL stays a plain int.
    const tzRaw = parseInt(c.req.query('tz') || '0', 10)
    const tzOffsetMin = zoneOffset(Number.isFinite(tzRaw) ? tzRaw : 0)
    const engine = parseEngineFilter(c.req.query('engine'))
    // Keyed by the rollup revision: a refresh of any session invalidates it.
    const { legacyOverview, rangeStart } = await import('../../stats/database/stats-queries')
    const now = Date.now()
    const key = JSON.stringify([rollupRevision(), range, rangeStart(range, now), tokenId, compact, tzOffsetMin, engine])
    const hit = await overviewCache.get(key, '', async () =>
      legacyOverview(await getDb(), { range, tokenId, compact, tzOffsetMin, engine, now }),
    )
    return c.json(hit.data)
  })

  // GET /api/dashboard/stats/users-overview?range=&tz=<IANA>&tzOffset=<min>&subject=<user|*>&rev=
  //
  // Every user-stats card of the admin page in ONE request: per-user cards
  // plus the all-users card ('*'), finished on the server in the viewer's
  // zone (cards-overview.ts). `subject` limits the answer to one card (a
  // card's own range switch). `rev` = the revision the client already has:
  // when nothing changed the answer is `{ unchanged: true }` and the page
  // keeps its state without re-rendering.
  api.get('/api/dashboard/stats/users-overview', async (c) => {
    const apiUser = apiUserName(c)
    const subjectRaw = c.req.query('subject') || null
    // A per-user token may only see its own card.
    const subject = apiUser ?? subjectRaw
    const range = (['all', '30d', '7d'].includes(c.req.query('range') ?? '') ? c.req.query('range') : 'all') as
      'all' | '30d' | '7d'
    const tz = c.req.query('tz') || null
    const tzOffsetMin = parseInt(c.req.query('tzOffset') || '0', 10) || 0
    const { getDb } = await import('../../stats/database/lifecycle')
    const { cardsOverview } = await import('../../stats/database/cards-overview')
    const engine = parseEngineFilter(c.req.query('engine'))
    const ready = rollupReady()
    const building = rollupBuilding()
    if (building) return c.json({ revision: rollupRevision(), ready, range, building })
    const query = { range, tz, tzOffsetMin, subject, engine, now: Date.now() }
    const zone = cardZone(query)
    const window = cardWindow(range, query.now, zone)
    const hit = await cardsCache.get(
      JSON.stringify([range, zone, subject, engine, window]),
      rollupRevision() + '.' + window,
      async () => cardsOverview(await getDb(), query),
    )
    if (c.req.query('rev') === hit.revision) return c.json({ unchanged: true, revision: hit.revision })
    return c.json({ revision: hit.revision, ready, range, cards: hit.data })
  })

  registerHistoryDeleteRoutes(api)
  registerSessionListRoute(api)
  registerSessionJsonlRoutes(api)
  registerSessionDeleteRoute(api)
  registerErrorStatsRoutes(api)
}
