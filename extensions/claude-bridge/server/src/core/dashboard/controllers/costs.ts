// ============================================================================
// GET /api/dashboard/costs — what every engine cost over the last N days: the
// period's total per engine and its amount per UTC hour (the client groups
// hours by the viewer's local day). Same rules as the users list
// (engine-spend.ts): the registry's price table, replaced per (session,
// engine) by the engine's own reported figure where it sent one. Admin only:
// it sums every user.
// ============================================================================

import type { Hono } from 'hono'
import { getDb } from '../../stats/database/lifecycle'
import { createRevisionCache } from '../../stats/database/revision-cache'
import { hourlySpendRows, reportedCosts } from '../../stats/database/engine-costs'
import { parseEngineFilter, type EngineFilter } from '../../stats/engine-filter'
import { denyApiToken } from '../authz'
import type { CostSeries } from '../../../shared/engine-spend'
import { addReported, addTableRow, SpendBook, spendSummary } from './engine-spend'

const TOTAL = '*'
export const MAX_COST_DAYS = 400

const cache = createRevisionCache<CostSeries>({ max: 8, maxStaleMs: 60_000 })

/** Hour-aligned start of the last `days` days. */
function periodStart(days: number, now: number): Date {
  return new Date(Math.floor((now - days * 86_400_000) / 3_600_000) * 3_600_000)
}

export async function costSeries(days: number, engine: EngineFilter, now = Date.now()): Promise<CostSeries> {
  const db = await getDb()
  const since = periodStart(days, now)
  const book = new SpendBook()
  for (const r of await hourlySpendRows(db, since.toISOString().slice(0, 19).replace('T', ' '), engine)) {
    // A session the engine priced itself counts at its own figure only.
    if (r.reported) continue
    addTableRow(book.at(r.key, r.engine), r)
    addTableRow(book.at(TOTAL, r.engine), r)
  }
  for (const r of await reportedCosts(db, 'hour', engine, since.toISOString())) {
    addReported(book.at(r.key, r.engine), r.usd, r.estimated)
    addReported(book.at(TOTAL, r.engine), r.usd, r.estimated)
  }
  const hours: CostSeries['hours'] = []
  for (const [hour, engines] of book.byKey) {
    if (hour === TOTAL) continue
    for (const [id, acc] of engines) {
      const usd = spendSummary(acc).usd
      if (usd > 0) hours.push({ hour, engine: id, usd })
    }
  }
  hours.sort((a, b) => a.hour.localeCompare(b.hour) || a.engine.localeCompare(b.engine))
  return { ready: true, since: since.toISOString(), engines: book.summaries(TOTAL), hours }
}

export function parseDays(value: string | undefined): number {
  const n = Number.parseInt(value ?? '', 10)
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_COST_DAYS) : 30
}

export function registerCostRoutes(api: Hono): void {
  api.get('/api/dashboard/costs', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const days = parseDays(c.req.query('days'))
    const engine = parseEngineFilter(c.req.query('engine'))
    const { rollupRevision, rollupBuildStatus } = await import('../../stats/database/rollup')
    const build = rollupBuildStatus()
    if (!build.ready) {
      const empty: CostSeries = {
        ready: false,
        building: build.pct,
        since: periodStart(days, Date.now()).toISOString(),
        engines: {},
        hours: [],
      }
      return c.json(empty)
    }
    const key = `${days}|${engine ?? 'all'}`
    return c.json((await cache.get(key, rollupRevision(), () => costSeries(days, engine))).data)
  })
}
