import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { createBridgeClient } from '../src/index'
import { WIRE } from '@kamin/bridge-client/protocol'
import { event, fakeHost, options } from './fake-host'

// A page that is looked at comes back seconds after its host, however long the
// host was away; a page that nobody sees asks nothing.

let page: EventTarget & { visibilityState: string }
let up: boolean
let asked: number
let host: ReturnType<typeof fakeHost>
let client: ReturnType<typeof createBridgeClient>
const win = globalThis as unknown as EventTarget & { document?: unknown }
const events = new EventTarget()

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  Object.assign(globalThis, {
    document: page,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  })
  up = true
  asked = 0
  host = fakeHost()
  client = createBridgeClient({ ...options(host), fetch: async () => {
    asked++
    if (!up) return new Response('{}', { status: 503 })
    return new Response('{"authenticated":true}', { headers: { 'content-type': 'application/json' } })
  } })
  const connected = client.connect()
  host.sockets[0].open()
  await connected
})
afterEach(() => {
  client.disconnect()
  mock.timers.reset()
  for (const name of ['document', 'addEventListener', 'removeEventListener']) delete (win as unknown as Record<string, unknown>)[name]
})

/** Runs the clock; what connects meanwhile is refused while the host is away. */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 50) {
    mock.timers.tick(50)
    for (let i = 0; i < 20; i++) await Promise.resolve()
    await new Promise((resolve) => setImmediate(resolve))
    const socket = host.sockets.at(-1)!
    if (socket.readyState === 0) { if (up) socket.open(); else socket.drop(1006) }
  }
}
async function outage(ms: number): Promise<void> {
  up = false
  host.sockets.at(-1)!.drop(1013)
  await pass(ms)
  assert.notEqual(client.connectionState, 'connected')
}

test('a visible page is back within seconds after a minute without the host', async () => {
  await outage(65_000)
  const attempts = host.sockets.length
  up = true
  await pass(3_200)
  assert.equal(client.connectionState, 'connected')
  assert.equal(host.sockets.length, attempts + 1)
  // One small request at a time, no more than one in a second and a half.
  assert.ok(asked <= 65 / 1.5 + 4, `${asked} requests`)
  const then = asked
  await pass(30_000)
  assert.equal(asked, then)
})

/** The host of this version; the network then carries nothing, and nothing closes. */
function silence() {
  host.sockets[0].push({ kind: 'event', channel: 'workspace:wire', args: [WIRE.workspace], pings: true })
  host.sockets[0].push(event('workspace:pong'))
}

test('a connection that does not answer is replaced once the host answers a request', async () => {
  silence()
  up = false
  await pass(20_000)
  assert.equal(host.sockets.length, 1, 'the open connection may still come back')
  assert.ok(asked > 0)
  up = true
  await pass(5_000)
  assert.equal(host.sockets.length, 2)
  assert.equal(client.connectionState, 'connected')
})

test('a connection that is heard again stays', async () => {
  silence()
  up = false
  await pass(12_000)
  up = true
  host.sockets[0].push(event('workspace:pong'))
  const then = asked
  await pass(3_000)
  assert.equal(host.sockets.length, 1)
  assert.ok(asked <= then + 1)
})

test('a lost network is asked about at once', async () => {
  silence()
  await pass(1_000)
  const pings = () => host.sockets[0].sent.filter(frame => frame.channel === 'workspace:ping').length
  const before = pings()
  events.dispatchEvent(new Event('offline'))
  assert.equal(pings(), before + 1)
})

test('a host of an older version is never asked', async () => {
  host.sockets[0].push({ kind: 'event', channel: 'workspace:wire', args: [WIRE.workspace] })
  await pass(60_000)
  assert.deepEqual(host.sockets[0].sent.filter(frame => frame.channel === 'workspace:ping'), [])
  assert.equal(host.sockets.length, 1)
})

test('a hidden page asks nothing and is back at once when it is shown', async () => {
  page.visibilityState = 'hidden'
  await outage(65_000)
  assert.equal(asked, 0)
  up = true
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  await pass(400)
  assert.equal(client.connectionState, 'connected')
})

test('the browser is online again: the page is back at once', async () => {
  await outage(63_000)
  up = true
  events.dispatchEvent(new Event('online'))
  await pass(400)
  assert.equal(client.connectionState, 'connected')
})

test('a host that answers and refuses the socket gets no more attempts than before', async () => {
  host.sockets[0].drop(1006)
  for (let i = 0; i < 1200; i++) {
    mock.timers.tick(50)
    await new Promise((resolve) => setImmediate(resolve))
    const socket = host.sockets.at(-1)!
    if (socket.readyState === 0) socket.drop(1006)
  }
  // 0.25, 1, 2, 4, 8, 16 and 30 s, each halved at most.
  assert.ok(host.sockets.length <= 10, `${host.sockets.length} attempts in a minute`)
})
