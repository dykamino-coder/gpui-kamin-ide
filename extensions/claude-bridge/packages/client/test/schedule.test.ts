// The one reconnect policy and the WHATWG socket port, as every client uses them.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ReconnectSchedule,
  reconnectDelay,
  RECONNECT_FIRST_MS,
  RECONNECT_MAX_MS,
  STABLE_RESET_MS,
  UNREACHED_MAX_MS,
  webSocketPort,
  type WebSocketLike,
} from '../host.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('jitters every step within [half, whole]: clients that lost one server do not return in step', () => {
  const delays = [0, 0.5, 0.999].map((r) => reconnectDelay(3, () => r))
  expect(delays).toEqual([4000, 3000, 2002])
  expect(reconnectDelay(0, () => 0.999)).toBeGreaterThanOrEqual(RECONNECT_FIRST_MS / 2)
  const spread = new Set(Array.from({ length: 50 }, () => new ReconnectSchedule().schedule(() => {})!.delay))
  expect(spread.size).toBeGreaterThan(10)
  vi.clearAllTimers()
})

it('retries fast once, then backs off 1, 2, 4 ... 30 s, one timer at a time, and resets only after a stable connection', () => {
  const retry = new ReconnectSchedule(() => 0)
  const due = vi.fn()
  const delays: number[] = []
  for (let i = 0; i < 8; i++) {
    const plan = retry.schedule(due)!
    expect(retry.schedule(due)).toBeNull()
    delays.push(plan.delay)
    vi.advanceTimersByTime(plan.delay)
  }
  expect(delays).toEqual([RECONNECT_FIRST_MS, 1000, 2000, 4000, 8000, 16_000, RECONNECT_MAX_MS, RECONNECT_MAX_MS])
  expect(due).toHaveBeenCalledTimes(8)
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

/** The longest pause over `times` connections that end the same way. */
function longest(retry: ReconnectSchedule, times: number, end: () => void): number {
  let most = 0
  for (let i = 0; i < times; i++) {
    retry.dialing()
    end()
    const { delay } = retry.schedule(() => {})!
    vi.advanceTimersByTime(delay)
    most = Math.max(most, delay)
  }
  return most
}

it('a network that drops every few seconds never makes the chat wait longer than a server that is away', () => {
  const retry = new ReconnectSchedule(() => 0)
  const used = (code?: number) => () => {
    retry.opened()
    retry.armStability()
    vi.advanceTimersByTime(3000)
    retry.lost(code)
  }
  expect(longest(retry, 12, used())).toBe(UNREACHED_MAX_MS)
  expect(longest(retry, 12, () => retry.lost())).toBe(UNREACHED_MAX_MS)
  // The server says so itself, or takes the client and is gone each time.
  retry.reset()
  expect(longest(retry, 12, used(1011))).toBe(RECONNECT_MAX_MS)
  retry.reset()
  const early = () => { retry.opened(); retry.lost() }
  expect(longest(retry, 3, early)).toBeLessThanOrEqual(UNREACHED_MAX_MS)
  expect(longest(retry, 12, early)).toBe(RECONNECT_MAX_MS)
  // One connection in use, and it was the network after all.
  expect(longest(retry, 1, used())).toBe(UNREACHED_MAX_MS)
  expect(longest(retry, 3, early)).toBe(UNREACHED_MAX_MS)
  // It opens the chat each time and is gone at once.
  retry.reset()
  expect(longest(retry, 12, () => {
    retry.opened()
    retry.armStability()
    vi.advanceTimersByTime(250)
    retry.lost()
  })).toBe(RECONNECT_MAX_MS)
})

it('a server that answers and refuses the connection is left alone for longer than one that is away', () => {
  const retry = new ReconnectSchedule(() => 0)
  retry.refused = true
  expect(longest(retry, 12, () => retry.lost())).toBe(RECONNECT_MAX_MS)
  retry.refused = false
  expect(longest(retry, 2, () => retry.lost())).toBe(UNREACHED_MAX_MS)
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
