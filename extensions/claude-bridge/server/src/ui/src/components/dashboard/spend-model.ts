// The Spend card's numbers, as pure data: one card per engine of the registry
// and one stacked bar per local day, the same for every engine (its name,
// color and order come from the registry, never from its id). The server's
// hours are UTC; days are the viewer's.

import type { CostSeries, EngineSpend } from '../../services/api-client'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'

export interface SpendCardData {
  id: string
  name: string
  color: string
  spend: EngineSpend
  /** Share of the period's total, 0..1. */
  share: number
  /** Where the amount comes from, in a few words. */
  caption: string
}

export interface SpendDay {
  key: string
  date: Date
  total: number
  parts: Array<{ engine: string; usd: number }>
}

const ZERO: Omit<EngineSpend, 'note' | 'basis'> = {
  usd: 0,
  reportedUsd: 0,
  estimated: false,
  unpricedTokens: 0,
  unpricedModels: [],
  pricesAsOf: null,
}

export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** What a card's amount is: the engine's own figure, the price table's, or both. */
export function spendCaption(name: string, s: EngineSpend): string {
  const own = `Reported by ${name}${s.estimated ? ' (estimate)' : ''}`
  if (s.reportedUsd > 0 && s.usd - s.reportedUsd <= 1e-9) return own
  const table = s.estimatedModelTokens ? `${s.basis}, partly estimated` : s.basis
  return s.reportedUsd > 0 ? `${own} + ${table}` : table
}

/** Registry engines to show: those the filter allows that are enabled or spent something. */
export function spendCards(
  series: CostSeries | null,
  engines: readonly DashboardEngine[],
  filter: string,
): SpendCardData[] {
  const spent = series?.engines ?? {}
  const shown = engines.filter(
    (e) =>
      (filter === 'all' || e.id === filter) &&
      (e.enabled || (spent[e.id]?.usd ?? 0) > 0 || (spent[e.id]?.unpricedTokens ?? 0) > 0),
  )
  const total = shown.reduce((sum, e) => sum + (spent[e.id]?.usd ?? 0), 0)
  return shown.map((e) => {
    const spend = spent[e.id] ?? { ...ZERO, note: '', basis: 'No spend in this period' }
    return {
      id: e.id,
      name: e.displayName,
      color: e.color,
      spend,
      share: total > 0 ? spend.usd / total : 0,
      caption:
        spend.usd > 0 || spend.unpricedTokens > 0 ? spendCaption(e.displayName, spend) : 'No spend in this period',
    }
  })
}

/** The last `days` local days, oldest first, each with its engines in registry order. */
export function spendDays(
  series: CostSeries | null,
  engineOrder: readonly string[],
  days: number,
  now = new Date(),
): SpendDay[] {
  const out: SpendDay[] = []
  const byKey = new Map<string, Map<string, number>>()
  for (const h of series?.hours ?? []) {
    const key = localDayKey(new Date(`${h.hour}${h.hour.length === 13 ? ':00:00' : ':00'}Z`))
    const day = byKey.get(key) ?? new Map<string, number>()
    byKey.set(key, day)
    day.set(h.engine, (day.get(h.engine) ?? 0) + h.usd)
  }
  const order = (engine: string) => {
    const i = engineOrder.indexOf(engine)
    return i < 0 ? engineOrder.length : i
  }
  const lastDay = series?.until ? new Date(Date.parse(series.until) - 1) : now
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(lastDay.getFullYear(), lastDay.getMonth(), lastDay.getDate() - i)
    const key = localDayKey(date)
    const parts = [...(byKey.get(key) ?? [])]
      .map(([engine, usd]) => ({ engine, usd }))
      .sort((a, b) => order(a.engine) - order(b.engine) || a.engine.localeCompare(b.engine))
    out.push({ key, date, total: parts.reduce((sum, p) => sum + p.usd, 0), parts })
  }
  return out
}

/** USD with the precision a chat's cents need: $0.034, not "<$0.01". */
export function formatUsd(usd: number): string {
  if (usd >= 100) return `$${usd.toFixed(0)}`
  if (usd >= 1) return `$${usd.toFixed(2)}`
  if (usd >= 0.01) return `$${usd.toFixed(3)}`
  if (usd > 0) return `$${usd.toFixed(4)}`
  return '$0'
}

/** Round axis maximum and ticks for USD amounts. */
export function usdTicks(max: number): number[] {
  if (max <= 0) return [0, 0.01]
  const raw = max / 4
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? 10 * mag
  const ticks: number[] = []
  for (let v = 0; v < max + step * 0.999; v += step) ticks.push(Number(v.toPrecision(6)))
  return ticks
}
