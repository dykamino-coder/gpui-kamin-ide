import { expect, it, vi } from 'vitest'
import { useEffect } from 'preact/compat'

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
import { EngineCards } from './components/dashboard/EngineCards'
import { api } from './services/api-client'

type Node = { type: unknown; props: any }
function find(node: any, type: unknown): Node | undefined {
  if (!node || typeof node !== 'object') return undefined
  if (Array.isArray(node)) return node.map((child) => find(child, type)).find(Boolean)
  return node.type === type ? node : find(node.props?.children, type)
}

it('delegates account reads to registry cards without a separate usage request', async () => {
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
    await vi.waitFor(() => expect(api.getAuthStatus).toHaveBeenCalled())
    const cards = find(SingleDashboard(), EngineCards)!.props
    expect(cards.accountDetails).toBeUndefined()
    expect(cards.refreshAccount).toBeUndefined()
    expect(api.getAccount).not.toHaveBeenCalled()
    expect(api.getUsage).not.toHaveBeenCalled()
  } finally {
    cleanup?.()
    vi.restoreAllMocks()
  }
})
