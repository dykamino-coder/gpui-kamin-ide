// close() from a state listener ends the connect in progress: no socket is
// made after it, no session starts, no ping or watchdog timer is left.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, type SessionStatus } from '../index.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function closingAt(status: SessionStatus) {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory })
  chat.onState((state) => {
    if (state.status === status) chat.close()
  })
  return { chat, net }
}

it('close() while connecting makes no socket', async () => {
  const { chat, net } = closingAt('connecting')
  chat.connect()
  expect(net.sockets).toEqual([])
  expect(chat.state.status).toBe('disconnected')
  await vi.advanceTimersByTimeAsync(120_000)
  expect(net.sockets).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('close() once connected starts no session and leaves no timer', async () => {
  const { chat, net } = closingAt('connected')
  chat.connect()
  net.latest().open()
  expect(net.latest().sent.map((frame) => frame.type)).not.toContain('session:create')
  expect(net.latest().closed).not.toBeNull()
  expect(chat.state.status).toBe('disconnected')
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(net.sockets.flatMap((socket) => socket.sent).map((frame) => frame.type)).toEqual(
    net.latest().sent.map((frame) => frame.type),
  )
  expect(net.latest().sent.map((frame) => frame.type)).not.toContain('session:ping')
  expect(net.sockets).toHaveLength(1)
})
