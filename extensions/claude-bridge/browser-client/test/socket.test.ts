// A listener's own fault must not end a working connection (audit H40).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BridgeSocketLike } from '../src/index'
import { createBrowserSocket } from '../src/socket'

function fakeSocket() {
  const closes: { code?: number; reason?: string }[] = []
  const socket = {
    readyState: 0,
    bufferedAmount: 0,
    onopen: null as null | (() => void),
    onmessage: null as null | ((event: { data: unknown }) => void),
    onclose: null as null | ((event: { code: number }) => void),
    onerror: null as null | (() => void),
    send() {},
    close(code?: number, reason?: string) { closes.push({ code, reason }) },
  }
  return { socket, closes }
}

test('a throwing listener neither closes the socket nor keeps the frame from other listeners', () => {
  const { socket, closes } = fakeSocket()
  const transport = createBrowserSocket({
    url: 'ws://127.0.0.1:1/bridge',
    createSocket: () => socket as unknown as BridgeSocketLike,
  })
  const received: unknown[] = []
  const errors: unknown[] = []
  const original = console.error
  console.error = (...args: unknown[]) => { errors.push(args) }
  try {
    transport.onHostMessage(() => { throw new Error('view bug') })
    transport.onHostMessage(frame => { received.push(frame) })
    transport.connect()
    socket.readyState = 1
    socket.onopen?.()
    socket.onmessage?.({ data: JSON.stringify({ kind: 'event', channel: 'sessions:changed', args: [] }) })
  } finally {
    console.error = original
    transport.dispose()
  }
  assert.equal(received.length, 1)
  assert.deepEqual(closes.filter(close => close.code === 4002), [])
  assert.equal(errors.length, 1, 'the listener fault is reported')
})

test('a frame that is not a host frame still closes the socket as invalid', () => {
  const { socket, closes } = fakeSocket()
  const transport = createBrowserSocket({
    url: 'ws://127.0.0.1:1/bridge',
    createSocket: () => socket as unknown as BridgeSocketLike,
  })
  transport.connect()
  socket.readyState = 1
  socket.onopen?.()
  socket.onmessage?.({ data: '{not json' })
  transport.dispose()
  assert.equal(closes[0]?.code, 4002)
})
