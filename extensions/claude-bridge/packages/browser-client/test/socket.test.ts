// A listener's own fault must not end a working connection (audit H40).
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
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

for (const fault of ['broken JSON', 'duplicate part', 'missing part', 'changed count'] as const) {
  test(`${fault} ends the socket immediately even if close is delayed`, () => {
    const { socket, closes } = fakeSocket()
    const states: string[] = []
    const transport = createBrowserSocket({
      url: 'ws://localhost/bridge', onState: state => states.push(state),
      createSocket: () => socket as unknown as BridgeSocketLike,
    })
    let disconnected = 0
    const received: unknown[] = []
    transport.onDisconnect(() => disconnected++)
    transport.onHostMessage(frame => received.push(frame))
    transport.connect()
    socket.readyState = 1
    socket.onopen?.()
    const receive = socket.onmessage!
    const ended = socket.onclose!
    const part = (index: number, count = 3) => receive({ data: JSON.stringify({
      kind: 'part', key: 'reply', index, count, data: ' ',
    }) })
    try {
      part(0)
      if (fault === 'broken JSON') receive({ data: '{' })
      if (fault === 'duplicate part') part(0)
      if (fault === 'missing part') part(2)
      if (fault === 'changed count') part(1, 4)
      assert.equal(disconnected, 1)
      assert.equal(states.at(-1), 'closed')
      assert.deepEqual(closes.map(c => c.code), [4002])
      assert.throws(() => transport.postMessage({ kind: 'send' }), /not sent/)
      receive({ data: JSON.stringify({ kind: 'event', channel: 'late' }) })
      ended({ code: 1006 })
      assert.equal(disconnected, 1)
      assert.equal(states.at(-1), 'closed')
      assert.deepEqual(received, [])
    } finally { transport.dispose() }
  })
}

/** How long the page waits before it dials again, at most, over twelve connections that end like this. */
function longestWait(t: { mock: typeof mock }, code: number): number {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  t.mock.method(Math, 'random', () => 0)
  const dialled: ReturnType<typeof fakeSocket>['socket'][] = []
  const transport = createBrowserSocket({
    url: 'ws://127.0.0.1:1/bridge',
    createSocket: () => {
      dialled.push(fakeSocket().socket)
      return dialled.at(-1) as unknown as BridgeSocketLike
    },
  })
  transport.connect()
  let longest = 0
  for (let i = 1; i <= 12; i++) {
    const socket = dialled.at(-1)!
    socket.readyState = 1
    socket.onopen?.()
    t.mock.timers.tick(3000)
    socket.onclose?.({ code })
    let waited = 0
    for (; dialled.length === i && waited < 60_000; waited += 250) t.mock.timers.tick(250)
    longest = Math.max(longest, waited)
  }
  transport.dispose()
  return longest
}

test('a network that drops every few seconds does not stretch the pause', t => {
  assert.ok(longestWait(t, 1006) <= 5000)
})

test('a host that closes each connection itself is left alone for longer', t => {
  assert.ok(longestWait(t, 1011) > 20_000)
})
