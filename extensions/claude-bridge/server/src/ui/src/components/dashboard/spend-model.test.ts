import { beforeEach, expect, it } from 'vitest'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import type { CostSeries, EngineSpend, UserSummary } from '../../services/api-client'
import { ADMIN_ENGINES } from '../../../../core/engine/engines'
import { dashboardEngines } from '../../signals/engines'
import { costLines } from '../layout/user-engine-lines'
import { formatUsd, localDayKey, spendCards, spendDays, usdTicks } from './spend-model'

// The Spend card and the users list draw every engine of the registry the same
// way: name, color and order from the registry, the amount from the server
// (the engine's own figure where it reported one, else its price table).

let engines: DashboardEngine[]
const spend = (over: Partial<EngineSpend>): EngineSpend => ({
  usd: 0,
  reportedUsd: 0,
  estimated: false,
  unpricedTokens: 0,
  unpricedModels: [],
  pricesAsOf: null,
  note: 'note',
  basis: 'basis',
  ...over,
})

beforeEach(() => {
  engines = ADMIN_ENGINES.map((engine) => ({
    ...engine,
    capabilities: engine.admin,
    enabled: true,
    cli: { available: true, version: 'fixture', reason: null },
    account: { loggedIn: true, error: null },
  })) as unknown as DashboardEngine[]
  dashboardEngines.value = engines
})

it('gives every registry engine a card, in registry order, with its own figure named as such', () => {
  const series: CostSeries = {
    ready: true,
    since: '2026-11-25T00:00:00.000Z',
    engines: {
      antigravity: spend({ usd: 0.75, reportedUsd: 0.75, estimated: true }),
      claude: spend({ usd: 2.25, basis: 'Anthropic API prices' }),
    },
    hours: [],
  }
  const cards = spendCards(series, engines, 'all')
  expect(cards.map((c) => c.id)).toEqual(engines.map((e) => e.id))
  const agy = cards.find((c) => c.id === 'antigravity')!
  expect(agy.caption).toBe(`Reported by ${agy.name} (estimate)`)
  expect(agy.share).toBeCloseTo(0.25, 9)
  expect(agy.color).toBe(engines.find((e) => e.id === 'antigravity')!.color)
  expect(cards.find((c) => c.id === 'claude')!.caption).toBe('Anthropic API prices')
  expect(cards.find((c) => c.id === 'codex')!.caption).toBe('No spend in this period')
  expect(spendCards(series, engines, 'antigravity').map((c) => c.id)).toEqual(['antigravity'])
})

it('stacks each local day with its engines in registry order', () => {
  const now = new Date(2026, 11, 2, 12)
  const at = (d: Date) => d.toISOString().slice(0, 13)
  const today = new Date(2026, 11, 2, 9)
  const yesterday = new Date(2026, 11, 1, 23)
  const series: CostSeries = {
    ready: true,
    since: '',
    engines: {},
    hours: [
      { hour: at(today), engine: 'antigravity', usd: 0.5 },
      { hour: at(today), engine: 'claude', usd: 1 },
      { hour: at(yesterday), engine: 'antigravity', usd: 0.25 },
    ],
  }
  const days = spendDays(
    series,
    engines.map((e) => e.id),
    3,
    now,
  )
  expect(days.map((d) => d.key)).toEqual(['2026-11-30', '2026-12-01', '2026-12-02'])
  expect(days[1]!.parts).toEqual([{ engine: 'antigravity', usd: 0.25 }])
  const order = engines.map((e) => e.id).filter((id) => id === 'claude' || id === 'antigravity')
  expect(days[2]!.parts.map((p) => p.engine)).toEqual(order)
  expect(days[2]!.total).toBeCloseTo(1.5, 9)
  expect(localDayKey(today)).toBe('2026-12-02')
})

it('keeps a chat-sized amount readable and the axis round', () => {
  expect(formatUsd(0.034)).toBe('$0.034')
  expect(formatUsd(0.0042)).toBe('$0.0042')
  expect(formatUsd(12.5)).toBe('$12.50')
  expect(usdTicks(0.034)).toEqual([0, 0.01, 0.02, 0.03, 0.04])
  expect(usdTicks(0)).toEqual([0, 0.01])
})

it('rev59-12 retains an engine with unpriced tokens after it is disabled', () => {
  const disabled = engines.map((e) => ({ ...e, enabled: false }))
  const series: CostSeries = {
    ready: true,
    since: '',
    hours: [],
    engines: { antigravity: spend({ unpricedTokens: 1234 }) },
  }
  expect(spendCards(series, disabled, 'all').map((c) => c.id)).toEqual(['antigravity'])
})

it('lists one cost line per engine with spend, the reported figure explained', () => {
  const u = {
    userName: 'alice',
    cost: 2,
    costs: {
      claude: spend({ usd: 2 }),
      antigravity: spend({ usd: 0.75, reportedUsd: 0.75, estimated: true }),
      codex: spend({}),
    },
  } as unknown as UserSummary
  const lines = costLines(u)
  expect(lines.map((l) => [l.engine, l.text])).toEqual([
    ['claude', '$2.00'],
    ['antigravity', '$0.75'],
  ])
  const name = engines.find((e) => e.id === 'antigravity')!.displayName
  expect(lines[1]!.tooltip).toBe(`${name} $0.75: cost reported by ${name} (its own estimate).`)
})
