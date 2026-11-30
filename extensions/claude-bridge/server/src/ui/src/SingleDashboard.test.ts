import { expect, it, vi } from 'vitest'
import { useEffect } from 'preact/compat'
import type { DashboardEngine } from '../../shared/dashboard-engines'
import { ADMIN_ENGINES } from '../../core/engine/engines'

vi.mock('preact/jsx-runtime', () => ({
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
}))
vi.mock('preact/jsx-dev-runtime', () => ({
  jsxDEV: (type: unknown, props: unknown) => ({ type, props }),
}))
vi.mock('preact/compat', () => ({
  memo: (component: unknown) => component,
  useState: (value: unknown) => [value, vi.fn()],
  useEffect: vi.fn(),
  useRef: () => ({ current: 0 }),
}))
vi.mock('./router', () => ({ navigateToConsole: vi.fn() }))
vi.mock('./signals/ui', async () => {
  const { signal } = await import('@preact/signals')
  return { selectedTokenId: signal(null), selectTokenId: vi.fn() }
})

import { SingleDashboard } from './SingleDashboard'
import { EngineCards, TerminalAccountCard } from './components/dashboard/EngineCards'
import { UsageBars } from './components/dashboard/UsageBars'
import { api } from './services/api-client'
import { accountCheckedAt } from './signals/server'

type Node = { type: unknown; props: any }
function find(node: any, type: unknown): Node | undefined {
  if (!node || typeof node !== 'object') return undefined
  if (Array.isArray(node)) return node.map((child) => find(child, type)).find(Boolean)
  return node.type === type ? node : find(node.props?.children, type)
}

it('keeps Claude account details, quotas and refresh out of a runnable terminal engine without an account source', async () => {
  vi.spyOn(api, 'getStatus').mockResolvedValue({} as any)
  vi.spyOn(api, 'getSessions').mockResolvedValue({ sessions: [] } as any)
  vi.spyOn(api, 'getRequests').mockResolvedValue([])
  vi.spyOn(api, 'getAuthStatus').mockResolvedValue({ loggedIn: true })
  vi.spyOn(api, 'refreshHealth').mockResolvedValue({} as any)
  vi.spyOn(api, 'getAccount').mockResolvedValue({ email: 'claude@example.test', plan: 'Max' } as any)
  const usage = { fiveHour: { utilization: 42 }, sevenDay: { utilization: 17 } }
  vi.spyOn(api, 'getUsage').mockResolvedValue(usage as any)
  SingleDashboard()
  const cleanup = vi.mocked(useEffect).mock.calls[1]![0]()
  try {
    await vi.waitFor(() => expect(accountCheckedAt.value).toBeInstanceOf(Date))
    const renderTerminal = find(SingleDashboard(), EngineCards)!.props.renderTerminal
    const engine: DashboardEngine = {
      ...ADMIN_ENGINES[2]!,
      capabilities: ADMIN_ENGINES[2]!.admin,
      runnable: true,
      enabled: true,
      loginCommand: 'synthetic-cli login',
      cli: { available: true, version: 'fixture', reason: null },
      account: { loggedIn: true, error: null },
    }
    const refresh = vi.fn(async () => {})
    const card = renderTerminal(engine, null, refresh) as Node
    expect(card.type).toBe(TerminalAccountCard)
    expect(card.props.items).toEqual([])
    expect(find(card, UsageBars)).toBeUndefined()
    expect(card.props.hint).toBeUndefined()
    expect(card.props.loading).toBe(false)
    vi.mocked(api.getAccount).mockClear()
    vi.mocked(api.getUsage).mockClear()
    await card.props.refresh()
    expect(refresh).toHaveBeenCalledOnce()
    expect(api.getAccount).not.toHaveBeenCalled()
    expect(api.getUsage).not.toHaveBeenCalled()

    // Источник выбирает данные даже при другом имени движка и без команды входа.
    const sourced = renderTerminal(
      { ...engine, accountSource: 'dashboard-account', loginCommand: null },
      null,
      refresh,
    ) as Node
    expect(sourced.props.items).toContainEqual({ label: 'Email', value: 'claude@example.test' })
    expect(sourced.props.items).toContainEqual({ label: 'Plan', value: 'Max' })
    expect(find(sourced, UsageBars)?.props.usage).toEqual(usage)
    expect(sourced.props.hint).toMatch(/ago$/)
    await sourced.props.refresh()
    expect(api.getAccount).toHaveBeenCalledWith(true)
    expect(api.getUsage).toHaveBeenCalledWith(true)
    expect(refresh).toHaveBeenCalledTimes(2)

    const refreshing = find(SingleDashboard(), EngineCards)!.props.renderTerminal(engine, null, refresh) as Node
    expect(refreshing.props.loading).toBe(false)
    expect(refreshing.props.hint).toBeUndefined()
  } finally {
    cleanup?.()
    vi.restoreAllMocks()
  }
})
