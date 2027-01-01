// SessionLink on its own: the parts a host relies on beyond BridgeSession.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RECONNECT_FIRST_MS, SessionLink, sessionEndpoint, UNREACHED_MAX_MS, webSocketFactory, type LinkHost, type WebSocketLike } from '../host.js'
import { fakeSockets, type FakeSocket } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function link(ping = false) {
  const net = fakeSockets({ ping })
  const calls: string[] = []
  const frames: unknown[] = []
  const host: LinkHost<FakeSocket> = {
    label: 'test',
    connecting: () => calls.push('connecting'),
    unreachable: () => calls.push('unreachable'),
    opened: () => calls.push('opened'),
    dispatch: (frame) => {
      if (frame.type === 'boom') throw new Error('handler bug')
      frames.push(frame)
    },
    failed: () => calls.push('failed'),
    closed: (code, _reason, intentional) => calls.push(`closed ${code}${intentional ? ' intentional' : ''}`),
    established: () => false,
    holds: () => false,
    retrying: ({ attempt }) => calls.push(`retry ${attempt}`),
    redial: () => calls.push('redial'),
    tick: () => calls.push('tick'),
  }
  return { link: new SessionLink(net.factory, host), net, calls, frames }
}

it('maps every server URL form to the session endpoint', () => {
  expect(sessionEndpoint('http://h:1')).toBe('ws://h:1/ws/session')
  expect(sessionEndpoint('https://h/')).toBe('wss://h/ws/session')
  expect(sessionEndpoint('wss://h/ws/session')).toBe('wss://h/ws/session')
})

it('a released socket is no longer heard, and teardown never reconnects', () => {
  const { link: l, net, calls } = link()
  l.connect('ws://x/ws/session')
  const first = net.latest()
  first.open()
  expect(l.release()).toBe(first)
  first.drop()
  expect(calls).toEqual(['connecting', 'opened'])
  l.connect('ws://x/ws/session')
  net.latest().open()
  l.halt()
  l.teardown()
  expect(calls.at(-1)).toBe('opened')
  vi.advanceTimersByTime(60_000)
  expect(net.sockets).toHaveLength(2)
})

it('a server that is not there is tried every few seconds; one that closes what it opened gets longer pauses', () => {
  const { link: l, net } = link()
  const pauses = (opens: boolean, used = false, code?: number) => {
    l.retry.reset()
    let longest = 0
    for (let i = 0; i < 12; i++) {
      l.connect('ws://x/ws/session')
      if (opens) net.latest().open()
      if (used) {
        l.armStability()
        vi.advanceTimersByTime(3000)
      }
      net.latest().drop(code)
      const from = Date.now()
      l.scheduleReconnect()
      vi.advanceTimersToNextTimer()
      longest = Math.max(longest, Date.now() - from)
    }
    return longest
  }
  expect(pauses(false)).toBeLessThanOrEqual(UNREACHED_MAX_MS)
  expect(pauses(true)).toBeGreaterThan(UNREACHED_MAX_MS * 2)
  // The chat was in use when the network went: the server refuses nothing.
  expect(pauses(true, true)).toBeLessThanOrEqual(UNREACHED_MAX_MS)
  expect(pauses(true, true, 1011)).toBeGreaterThan(UNREACHED_MAX_MS * 2)
})

it('a closed socket is no longer heard', () => {
  const { link: l, net, calls } = link()
  l.connect('ws://x/ws/session')
  const socket = net.latest()
  socket.open()
  socket.drop()
  const before = [...calls]
  socket.open()
  socket.drop()
  expect(calls).toEqual(before)
})

it('a released socket leaves no watchdog behind', () => {
  const { link: l, net } = link(true)
  l.connect('ws://x/ws/session')
  net.latest().open()
  l.armEstablish()
  l.release()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(60_000)
  expect(l.establishFailures).toBe(0)
})

it('terminates a socket that missed two ping cycles; pongs and frames keep it alive', () => {
  const { link: l, net, calls } = link(true)
  l.connect('ws://x/ws/session')
  const socket = net.latest()
  socket.open()
  vi.advanceTimersByTime(15_000)
  expect(socket.pings).toBe(1)
  socket.pong()
  vi.advanceTimersByTime(15_000)
  socket.frame({ type: 'jsonl:status' })
  vi.advanceTimersByTime(15_000)
  expect(socket.closed).toBeNull()
  vi.advanceTimersByTime(30_000)
  expect(socket.closed).toEqual({ code: 1006 })
  expect(calls).toContain('closed 1006')
  expect(calls.filter((call) => call === 'tick').length).toBeGreaterThanOrEqual(3)
})

it('without protocol pings the watchdog never kills a quiet socket', () => {
  const { link: l, net } = link(false)
  l.connect('ws://x/ws/session')
  net.latest().open()
  vi.advanceTimersByTime(120_000)
  expect(net.latest().closed).toBeNull()
})

it('a lost frame closes the socket once per window and is logged without its content', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { link: l, net, frames } = link()
  l.connect('ws://x/ws/session')
  net.latest().open()
  net.latest().frame({ type: 'ok' })
  net.latest().raw('{"type":"boom","secret":"token-abc"}')
  expect(frames).toEqual([{ type: 'ok' }])
  expect(net.latest().closed).toEqual({ code: 1011, reason: 'Lost server event: boom' })
  expect(String(error.mock.calls)).toContain('test: lost')
  expect(String(error.mock.calls)).not.toContain('token-abc')
})

it('a socket that cannot be created is reported and retried', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0) // no jitter: the whole first step
  const calls: string[] = []
  const l = new SessionLink(
    () => {
      throw new Error('bad url')
    },
    {
      label: 't',
      connecting: () => {},
      unreachable: () => calls.push('unreachable'),
      opened: () => {},
      dispatch: () => {},
      failed: () => {},
      closed: () => {},
      established: () => false,
      holds: () => false,
      retrying: ({ delay }) => calls.push(`retry in ${delay}`),
      redial: () => calls.push('redial'),
    },
  )
  l.connect('ws://x')
  vi.advanceTimersByTime(RECONNECT_FIRST_MS)
  expect(calls).toEqual(['unreachable', `retry in ${RECONNECT_FIRST_MS}`, 'redial'])
})

it('the standard WebSocket adapter decodes binary frames and keeps close codes a page may send', () => {
  const made: (WebSocketLike & { closes: unknown[] })[] = []
  class Fake {
    binaryType = 'blob'
    readyState = 1
    bufferedAmount = 0
    closes: unknown[] = []
    onopen: ((event: unknown) => void) | null = null
    onmessage: ((event: { data: unknown }) => void) | null = null
    onclose: ((event: { code: number; reason: string }) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    constructor(readonly url: string) {
      made.push(this as never)
    }
    send(): void {}
    close(code?: number, reason?: string): void {
      this.closes.push([code, reason])
    }
  }
  const seen: string[] = []
  const socket = webSocketFactory(Fake)('wss://h/ws/session', {
    open: () => {},
    message: (raw) => seen.push(raw.toString()),
    alive: () => {},
    close: () => {},
    error: () => {},
  })
  const ws = made[0]!
  expect(ws.binaryType).toBe('arraybuffer')
  ws.onmessage!({ data: new TextEncoder().encode('{"type":"a"}').buffer })
  ws.onmessage!({ data: '{"type":"b"}' })
  expect(seen).toEqual(['{"type":"a"}', '{"type":"b"}'])
  socket.close(1011, 'Lost')
  socket.close(4003, 'taken')
  expect(ws.closes).toEqual([
    [1000, 'Lost'],
    [4003, 'taken'],
  ])
})
