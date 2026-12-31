// What a person waits for while nothing gets through: he hears of it in seconds,
// and not because of a short break.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HEARTBEAT_ANSWER_MS as ANSWER, HEARTBEAT_DEAD_MS as DEAD, HEARTBEAT_QUIET_MS as QUIET, SessionLink, type LinkHost } from '../host.js'
import { fakeSockets, type FakeSocket } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function opened() {
  const net = fakeSockets()
  const silent: boolean[] = []
  const none = () => {}
  const host = {
    label: 'test', connecting: none, unreachable: none, opened: none, dispatch: none, failed: none, closed: none,
    established: () => true, holds: () => false, retrying: none, redial: none, silent: (now) => silent.push(now),
  } satisfies LinkHost<FakeSocket>
  const link = new SessionLink(net.factory, host)
  link.connect('ws://x/ws/session')
  const socket = net.latest()
  socket.open()
  const pong = () => socket.frame({ type: 'session:pong' })
  const pings = () => socket.sent.filter(({ type }) => type === 'session:ping').length
  pong()
  return { link, socket, silent, pong, pings }
}

it('a stream that stops is told of in seconds, and its return at once; the socket stays', () => {
  const { socket, silent, pong } = opened()
  socket.frame({ type: 'session:activity' })
  vi.advanceTimersByTime(QUIET + ANSWER - 1)
  expect(silent).toEqual([])
  vi.advanceTimersByTime(1)
  expect(silent).toEqual([true])
  vi.advanceTimersByTime(ANSWER)
  expect(silent).toEqual([true])
  pong()
  expect(silent).toEqual([true, false])
  expect(socket.closed).toBeNull()
})

it('a message sent after a quiet time asks at once', () => {
  const { link, silent, pings } = opened()
  vi.advanceTimersByTime(QUIET)
  const before = pings()
  link.send({ type: 'session:input', data: 'a' })
  link.send({ type: 'session:input', data: 'b' })
  expect(pings()).toBe(before + 1)
  vi.advanceTimersByTime(ANSWER)
  expect(silent).toEqual([true])
})

it('a message sent right after an answer is asked about as soon', () => {
  const { link, silent, pong } = opened()
  vi.advanceTimersByTime(QUIET)
  pong()
  vi.advanceTimersByTime(QUIET / 2)
  link.send({ type: 'session:input', data: 'a' })
  vi.advanceTimersByTime(QUIET / 2 + ANSWER)
  expect(silent).toEqual([true])
})

it('a break shorter than the answer time is not told of', () => {
  const { socket, silent, pong } = opened()
  for (let i = 0; i < 20; i++) {
    socket.frame({ type: 'session:activity' })
    vi.advanceTimersByTime(QUIET + ANSWER - 500)
    pong()
  }
  expect(silent).toEqual([])
})

it('a quiet chat is asked no more often than before', () => {
  const { pong, pings } = opened()
  for (let i = 0; i < 600; i++) {
    const before = pings()
    vi.advanceTimersByTime(100)
    if (pings() > before) pong()
  }
  expect(pings()).toBe(1 + 6) // the first one, then every ten seconds
})

it('a computer that slept reads the answer before it says anything', () => {
  const { link, silent, pong } = opened()
  vi.advanceTimersByTime(QUIET)
  link.send({ type: 'session:input', data: 'a' })
  vi.setSystemTime(Date.now() + 3_600_000)
  vi.advanceTimersByTime(ANSWER)
  expect(silent).toEqual([])
  pong()
  vi.advanceTimersByTime(ANSWER)
  expect(silent).toEqual([])
})

it('a large message on its way out is not silence', () => {
  const { link, socket, silent } = opened()
  vi.advanceTimersByTime(QUIET)
  const out = Object.assign(socket, { bufferedAmount: 1000 })
  link.send({ type: 'session:input', data: 'a' })
  for (let i = 0; i < 3; i++) {
    out.bufferedAmount -= 300
    vi.advanceTimersByTime(ANSWER)
  }
  expect(silent).toEqual([])
  vi.advanceTimersByTime(ANSWER)
  expect(silent).toEqual([true])
})

it('a silent socket is dropped only when it is dead', () => {
  const { socket } = opened()
  vi.advanceTimersByTime(DEAD)
  expect(socket.closed).toBeNull()
  vi.advanceTimersByTime(10_000)
  expect(socket.closed).toEqual({ code: 1006 })
})
