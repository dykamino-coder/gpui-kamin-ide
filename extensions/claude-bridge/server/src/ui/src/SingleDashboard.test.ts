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
vi.mock('./signals/users-column', () => ({ usersInColumn: { value: true } }))
vi.mock('./router', () => ({ navigateToConsole: vi.fn() }))
vi.mock('./signals/ui', async () => {
  const { signal } = await import('@preact/signals')
  return { selectedTokenId: signal(null), selectTokenId: vi.fn() }
})

import { SingleDashboard } from './SingleDashboard'

// The page draws every chart: a request or a clock of its own is paid for by all of them.
it('asks only for the server state and the sessions, every 5 seconds', async () => {
  vi.useFakeTimers()
  const asked: string[] = []
  const page = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', page)
  vi.stubGlobal('sessionStorage', { getItem: () => null })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(new URL(String(url), 'http://bridge.test').pathname)
      return new Response(JSON.stringify({ sessions: [], revision: 0 }), {
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  SingleDashboard()
  expect(vi.mocked(useEffect)).toHaveBeenCalledOnce()
  const leave = vi.mocked(useEffect).mock.calls[0]![0]() as () => void
  const both = ['/api/dashboard/sessions', '/api/dashboard/status']
  try {
    await vi.advanceTimersByTimeAsync(4_900)
    expect(asked.sort()).toEqual(both)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(asked.sort()).toEqual([...both, ...both].sort())
  } finally {
    leave()
  }
  await vi.advanceTimersByTimeAsync(20_000)
  expect(asked).toHaveLength(4)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
