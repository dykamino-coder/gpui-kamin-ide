// The one reconnect policy and the WHATWG socket port, as every client uses them.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReconnectSchedule, RECONNECT_MAX_MS, STABLE_RESET_MS, webSocketPort, type WebSocketLike } from '../index.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('backs off 1, 2, 4 ... 30 s, one timer at a time, and resets only after a stable connection', () => {
  const retry = new ReconnectSchedule()
  const due = vi.fn()
  const delays: number[] = []
  for (let i = 0; i < 7; i++) {
    const plan = retry.schedule(due)!
    expect(retry.schedule(due)).toBeNull()
    delays.push(plan.delay)
    vi.advanceTimersByTime(plan.delay)
  }
  expect(delays).toEqual([1000, 2000, 4000, 8000, 16_000, RECONNECT_MAX_MS, RECONNECT_MAX_MS])
  expect(due).toHaveBeenCalledTimes(7)
  retry.armStability()
  vi.advanceTimersByTime(STABLE_RESET_MS - 1)
  retry.clearStability() // dropped just before proving stable
  vi.advanceTimersByTime(STABLE_RESET_MS)
  expect(retry.schedule(due)!.delay).toBe(RECONNECT_MAX_MS)
  retry.cancel()
  retry.armStability()
  vi.advanceTimersByTime(STABLE_RESET_MS)
  expect(retry.schedule(due)!.attempt).toBe(1)
  retry.reset()
  expect(vi.getTimerCount()).toBe(0)
})

it('the port reports text, refuses what is not text, and a released socket retains nothing', () => {
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: vi.fn(),
    close: vi.fn(),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  } as unknown as WebSocketLike & { onmessage: (event: { data: unknown }) => void }
  const seen: string[] = []
  const unreadable = vi.fn()
  const socket = webSocketPort(() => ws)('wss://h/bridge', {
    open: () => {},
    message: (raw) => seen.push(raw.toString()),
    alive: () => {},
    close: () => {},
    error: () => {},
    unreadable,
  })
  ws.onmessage({ data: '{"kind":"event"}' })
  ws.onmessage({ data: { size: 3 } })
  expect(seen).toEqual(['{"kind":"event"}'])
  expect(unreadable).toHaveBeenCalledOnce()
  socket.release!()
  expect(ws.onmessage).toBeNull()
  expect(ws.onclose).toBeNull()
})
