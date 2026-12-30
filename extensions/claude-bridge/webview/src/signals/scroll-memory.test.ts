// Live 1.0.167 (W21): switching chats replaces the chat document. The host hands
// the next document only the page's saved state, so a reading place kept in page
// memory alone was gone on return and the chat opened at its end.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  state: undefined as unknown,
  setState: vi.fn(),
}))
vi.mock('../lib/webview-api', () => ({
  vscodeApi: {
    getState: () => api.state,
    setState: (value: unknown) => {
      api.setState(value)
      api.state = value
    },
  },
}))

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  api.setState.mockClear()
})
afterEach(() => vi.useRealTimers())

const place = { scrollTop: 900, atBottom: false, anchor: { key: 'u1', offset: -12 } }

it('a replaced document starts with the reading places the previous one kept', async () => {
  api.state = { ls: { theme: 'dark' }, scroll: { tab: place } }
  const { tabScrollMemory } = await import('./scroll-memory')
  expect(tabScrollMemory.get('tab')).toEqual(place)
})

it('a remembered place reaches the saved state without touching the page settings', async () => {
  api.state = { ls: { theme: 'dark' } }
  const { rememberScroll } = await import('./scroll-memory')
  rememberScroll('tab', place)
  rememberScroll('tab', { ...place, scrollTop: 950 })
  await vi.advanceTimersByTimeAsync(1000)
  expect(api.setState).toHaveBeenCalledOnce()
  expect(api.state).toEqual({ ls: { theme: 'dark' }, scroll: { tab: { ...place, scrollTop: 950, changedAt: expect.any(Number) } } })
})

it('keeps the most recently read chats only', async () => {
  api.state = undefined
  const { rememberScroll, tabScrollMemory } = await import('./scroll-memory')
  for (let i = 0; i < 40; i++) rememberScroll(`t${i}`, { scrollTop: i, atBottom: false })
  rememberScroll('t0', { scrollTop: 0, atBottom: false })
  await vi.advanceTimersByTimeAsync(1000)
  const saved = (api.state as { scroll: Record<string, unknown> }).scroll
  expect(Object.keys(saved)).toHaveLength(32)
  expect(saved).toHaveProperty('t0')
  expect(saved).not.toHaveProperty('t8')
  expect(tabScrollMemory.size).toBe(32)
})

it('restores the newest reading choice across windows in either order', async () => {
  const older = { ...place, changedAt: 10 }
  const newer = { ...place, scrollTop: 400, changedAt: 20 }
  api.state = { scroll: { first: older, second: newer, legacy: place } }
  const { restorePlaces, tabScrollMemory } = await import('./scroll-memory')
  restorePlaces([['first', newer], ['second', older], ['legacy', newer]])
  for (const id of ['first', 'second', 'legacy']) expect(tabScrollMemory.get(id)).toEqual(newer)
})

it('gives a place to the tab it was read in, not to the same chat of another connection', async () => {
  const kept = { ...place, changedAt: 10 }
  api.state = { scroll: { mine: { ...kept, owner: 'chat:A' }, gone: { ...kept, owner: 'chat:B' }, reused: { ...kept, owner: 'chat:C' } } }
  const { tabs } = await import('./tabs')
  const { adoptPlaces, tabScrollMemory } = await import('./scroll-memory')
  const open = [['mine', 'A'], ['other', 'B'], ['reused', 'D']].map(([id, conversationId]) => ({ id, conversationId }))
  tabs.value = open as typeof tabs.value
  adoptPlaces(open)
  expect(open.map(({ id }) => tabScrollMemory.get(id))).toEqual([kept, undefined, undefined])
})

it('keeps the place of a chat by its tab for the next document', async () => {
  api.state = undefined
  const { tabs } = await import('./tabs')
  const { rememberScroll } = await import('./scroll-memory')
  tabs.value = [{ id: 'mine', conversationId: 'A' }] as typeof tabs.value
  rememberScroll('mine', place)
  await vi.advanceTimersByTimeAsync(1000)
  expect(api.state).toEqual({ scroll: { mine: { ...place, owner: 'chat:A', changedAt: expect.any(Number) } } })
})

it('a cache handoff flushes immediately and refuses a failed reading snapshot until it can retry', async () => {
  api.state = {}
  const { rememberScroll, save } = await import('./scroll-memory')
  rememberScroll('tab', place)
  api.setState.mockImplementationOnce(() => { throw new Error('snapshot full') })
  expect(save()).toBe(false)
  expect(save()).toBe(true)
  expect(api.state).toMatchObject({ scroll: { tab: place } })
  vi.advanceTimersByTime(150)
  expect(api.setState).toHaveBeenCalledTimes(2)
})
