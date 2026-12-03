// ============================================================================
// Dashboard users endpoint — per-user aggregated statistics
// ============================================================================

import type { Hono } from 'hono'
import { getDb } from '../../stats/database/lifecycle'
import {
  engineRollupStats,
  userContextTokens,
  userCostRows,
  userTotals,
  type UserTotalsRow,
} from '../../stats/database/stats-queries'
import { createRevisionCache } from '../../stats/database/revision-cache'
import { getAllSessions } from '../../pty/session-manager'
import { denyApiToken, denyForeignUser } from '../authz'
import { parseEngineFilter, type EngineFilter } from '../../stats/engine-filter'
import { warnLog } from '../../logging'
import { readSessionOwners } from '../../stats/database/session-owners'
import { reportedCosts, reportedSessionRows } from '../../stats/database/engine-costs'
import { addReported, addTableRow, SpendBook, type EngineSpend } from './engine-spend'

export { tierForModel } from './engine-spend'

const usersCache = createRevisionCache<{
  aggRows: UserTotalsRow[]
  spend: SpendBook
  ctxByUser: Map<string, number>
  enginesByUser: Map<string, Record<string, unknown>>
}>({ max: 3, maxStaleMs: 60_000 })

/** Every engine's spend per user: the registry's price table over the
 *  per-(user, model) totals, and, for the sessions an engine priced itself
 *  (agy's `system/engine_cost` lines), its own figure instead (engine-spend.ts). */
export async function userSpend(db: Awaited<ReturnType<typeof getDb>>, engine: EngineFilter): Promise<SpendBook> {
  const spend = new SpendBook()
  for (const r of await userCostRows(db, engine)) addTableRow(spend.at(r.user_name, r.engine), r)
  for (const r of await reportedSessionRows(db, engine)) addTableRow(spend.at(r.key, r.engine), r, -1)
  for (const r of await reportedCosts(db, 'user', engine)) addReported(spend.at(r.key, r.engine), r.usd, r.estimated)
  return spend
}

async function loadUserStats(engine: EngineFilter) {
  const db = await getDb()
  // Same formulas as the former raw jsonl_events scans.
  const aggRows = await userTotals(db, Date.now(), engine)
  const spend = await userSpend(db, engine)
  // Sum of per-session real-text Context (last-assistant effective
  // input). Matches the per-session Context column in Sessions modal.
  const ctxByUser = await userContextTokens(db, engine)
  const enginesByUser = new Map<string, Record<string, unknown>>()
  for (const [user, stats] of Object.entries(await engineRollupStats(db, { engine }))) {
    if (user === '*') continue
    enginesByUser.set(
      user,
      Object.fromEntries(
        Object.entries(stats.engines).map(([key, r]) => [
          key,
          {
            sessions: r.sessions,
            totalInputs: r.userMessages,
            responses: r.assistantMessages,
            tokens: r.tokens,
          },
        ]),
      ),
    )
  }
  return { aggRows, spend, ctxByUser, enginesByUser }
}

async function loadRoster() {
  await getDb() // Ensure the durable owner snapshot is loaded after open/reopen.
  const raw = readSessionOwners()
  const aggRows: UserTotalsRow[] = raw.map((r) => ({
    user_name: r.user_name,
    user_inputs: 0,
    input_uncached: 0,
    output_tokens: 0,
    cache_read: 0,
    cache_creation: 0,
    first_seen: r.first_seen,
    last_seen: r.last_seen,
    tokens_7d: 0,
    tokens_30d: 0,
  }))
  return {
    aggRows,
    spend: new SpendBook(),
    ctxByUser: new Map<string, number>(),
    enginesByUser: new Map<string, Record<string, unknown>>(),
  }
}

/** The fields older dashboards read: `cost` = engines priced at Anthropic's
 *  table, `apiEquivalent` = every other engine (by table, never by name). */
function legacyCost(costs: Record<string, EngineSpend>, spend: SpendBook, user: string) {
  let cost = 0
  const apiEquivalent: Record<string, unknown> = {}
  for (const [engine, c] of Object.entries(costs)) {
    if (spend.at(user, engine).pricing === 'anthropic') {
      cost += c.usd
      continue
    }
    const { usd, unpricedTokens, unpricedModels, pricesAsOf, note } = c
    apiEquivalent[engine] = { apiEquivalentUsd: usd, unpricedTokens, unpricedModels, pricesAsOf, note }
  }
  return { cost, apiEquivalent }
}

export function registerUserRoutes(api: Hono): void {
  // GET /api/dashboard/users — aggregated per-user summary.
  //
  // Source: the stats rollup of live sessions (session_tokens.deleted = 0),
  // same model as Stats overview. Active PTY session count is layered in from the live
  // session manager. No legacy `requests` / OTel reads — those are
  // unpopulated in PTY mode and were producing inconsistent numbers.
  api.get('/api/dashboard/users', async (c) => {
    // Cross-user roster — admin only; a per-user token can't enumerate everyone.
    const denied = denyApiToken(c)
    if (denied) return denied
    const engine = parseEngineFilter(c.req.query('engine'))
    // Rollup read model (stats-queries.ts), served stale-while-revalidate
    // across rollup revisions; live PTY counts are layered on per request.
    const { rollupRevision, rollupBuildStatus } = await import('../../stats/database/rollup')
    const build = rollupBuildStatus()
    if (!build.ready) c.header('X-Stats-Building', String(build.pct))
    const { aggRows, spend, ctxByUser, enginesByUser } = build.ready
      ? (await usersCache.get(engine ?? 'all', rollupRevision(), () => loadUserStats(engine))).data
      : await loadRoster()
    const aggMap = new Map(aggRows.map((r) => [r.user_name, r]))
    const ptySessions = getAllSessions().filter((s) => !engine || s.engine === engine)
    const activeSessionsByUser = new Map<string, number>()
    for (const s of ptySessions) {
      activeSessionsByUser.set(s.userName, (activeSessionsByUser.get(s.userName) || 0) + 1)
    }

    const allUsers = new Set<string>()
    for (const r of aggRows) allUsers.add(r.user_name)
    for (const s of ptySessions) if (s.userName) allUsers.add(s.userName)

    const users = [...allUsers]
      .map((userName) => {
        const r = aggMap.get(userName)
        const costs = spend.summaries(userName)
        return {
          userName,
          activeSessions: activeSessionsByUser.get(userName) || 0,
          totalInputs: r?.user_inputs ?? 0,
          tokens: {
            input: r?.input_uncached ?? 0,
            output: r?.output_tokens ?? 0,
            cacheRead: r?.cache_read ?? 0,
            cacheCreation: r?.cache_creation ?? 0,
          },
          // Sum of per-session real-text Context (matches Sessions modal).
          contextTokens: ctxByUser.get(userName) ?? 0,
          // Every engine's spend by engine id, one shape for all of them:
          // its registry table's price, or its own reported figure.
          costs,
          ...legacyCost(costs, spend, userName),
          engines: enginesByUser.get(userName) ?? {},
          firstSeen: r?.first_seen ?? null,
          lastSeen: r?.last_seen ?? null,
          // Token flow (in + out + cache) per rolling window, for sidebar sorting.
          periodTokens: { d7: r?.tokens_7d ?? 0, d30: r?.tokens_30d ?? 0 },
        }
      })
      .sort((a, b) => {
        if (a.activeSessions !== b.activeSessions) return b.activeSessions - a.activeSessions
        if (a.lastSeen && b.lastSeen) return b.lastSeen.localeCompare(a.lastSeen)
        return 0
      })

    return c.json(users)
  })

  // GET /api/dashboard/users/:userName/requests — recent requests for a user
  api.get('/api/dashboard/users/:userName/requests', async (c) => {
    const userName = c.req.param('userName')
    const denied = denyForeignUser(c, userName)
    if (denied) return denied
    const limit = parseInt(c.req.query('limit') || '50', 10)
    const db = await getDb()

    const rows = (
      await db.runAndReadAll(
        `
      SELECT * FROM requests
      WHERE user_name = ?
      ORDER BY timestamp DESC
      LIMIT ?
    `,
        [userName, limit],
      )
    ).getRowObjects() as Array<Record<string, unknown>>

    const entries = rows.map((row) => ({
      id: row.id,
      timestamp: row.timestamp,
      endpoint: row.endpoint,
      method: row.method || 'POST',
      model: row.model || '',
      userName: row.user_name,
      durationMs: Number(row.duration_ms ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cacheReadTokens: Number(row.cache_read_tokens ?? 0),
      cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
      toolsUsed: safeParseArray(row.tools_used as string),
      status: row.status || 'success',
      statusCode: Number(row.status_code ?? 200),
      error: row.error || undefined,
      isUserRequest: row.is_user_request === 1 || row.is_user_request === 1n,
      userMessage: row.user_message || undefined,
      sessionKey: row.session_key || undefined,
    }))

    return c.json(entries)
  })
}

function safeParseArray(str: string | null | undefined): string[] {
  if (!str) return []
  try {
    return JSON.parse(str)
  } catch (error) {
    warnLog('stats user metadata JSON invalid', { error: error instanceof Error ? error.name : 'parse failed' })
    return []
  }
}
