// ============================================================================
// GET /api/dashboard/costs — what every engine cost over the last N days: the
// period's total per engine and its amount per UTC quarter hour (the client
// groups these by the viewer's local day). Cards and bars share the viewer's
// calendar window. The registry prices uncovered usage; native reports replace
// only their covered requests, as in the users list (engine-spend.ts). Admin only:
// it sums every user.
// ============================================================================

import type { Hono } from 'hono'
import { getDb } from '../../stats/database/lifecycle'
import { createRevisionCache } from '../../stats/database/revision-cache'
import { hourlySpendRows, reportedCosts } from '../../stats/database/engine-costs'
import { parseEngineFilter, type EngineFilter } from '../../stats/engine-filter'
import { denyApiToken } from '../authz'
import type { CostSeries } from '@kamin/bridge-contracts/engine-spend'
import { addReported, addTableRow, SpendBook, spendSummary } from './engine-spend'
import { costWindow, costTimezone } from '@kamin/bridge-contracts/cost-window'

const TOTAL = '*'
export const MAX_COST_DAYS = 400

const cache = createRevisionCache<CostSeries>({ max: 8, maxStaleMs: 60_000 })

export async function costSeries(
  days: number,
  engine: EngineFilter,
  now = Date.now(),
  timezone = 'UTC',
): Promise<CostSeries> {
  const db = await getDb()
  const { since, until } = costWindow(days, now, timezone)
  const book = new SpendBook()
  for (const r of await hourlySpendRows(db, since.toISOString(), engine, until.toISOString())) {
    // Covered requests count at their allocated native figure only.
    if (r.reported) continue
    addTableRow(book.at(r.key, r.engine), r)
    addTableRow(book.at(TOTAL, r.engine), r)
  }
  for (const r of await reportedCosts(db, 'hour', engine, since.toISOString(), until.toISOString())) {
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
  return { ready: true, since: since.toISOString(), until: until.toISOString(), engines: book.summaries(TOTAL), hours }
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
    const timezone = costTimezone(c.req.query('timezone'))
    const { rollupRevision, rollupBuildStatus } = await import('../../stats/database/rollup-source')
    const build = rollupBuildStatus()
    if (!build.ready) {
      const empty: CostSeries = {
        ready: false,
        building: build.pct,
        since: costWindow(days, Date.now(), timezone).since.toISOString(),
        engines: {},
        hours: [],
      }
      return c.json(empty)
    }
    const key = `${days}|${engine ?? 'all'}|${timezone}|${costWindow(days, Date.now(), timezone).since.toISOString()}`
    return c.json((await cache.get(key, rollupRevision(), () => costSeries(days, engine, Date.now(), timezone))).data)
  })
}
