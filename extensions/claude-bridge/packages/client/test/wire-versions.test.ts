// One wire number per channel (transport/wire-versions.ts): the rule, and the
// session socket's opener and answer.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession } from '../host.js'
import { WIRE, agreeWire, peerWire, readWireAnswer, readWireRefusal } from '../transport/wire-versions.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('reads a peer without a number (1.0.182 and older) as wire 1 on every channel', () => {
  for (const channel of Object.keys(WIRE) as (keyof typeof WIRE)[]) {
    expect(agreeWire(channel, undefined)).toEqual({ ok: true, version: 1 })
    expect(readWireAnswer(channel, undefined)).toEqual({ ok: true, version: 1 })
  }
  expect(peerWire('1')).toBe(1) // an HTTP header
  expect(peerWire(0)).toBeNull()
  expect(peerWire('1.5')).toBeNull()
})

it('agrees on the lower number with a newer opener and refuses what it cannot read, typed and readable', () => {
  expect(agreeWire('session', WIRE.session + 1)).toEqual({ ok: true, version: WIRE.session })
  const bad = agreeWire('dashboard', 'two')
  expect(bad.ok).toBe(false)
  if (bad.ok) return
  expect(bad.refusal).toMatchObject({ kind: 'wire-refused', channel: 'dashboard', newest: WIRE.dashboard, theirs: 'two' })
  expect(bad.refusal.message).toMatch(/dashboard wire .* Update the older side/)
  expect(readWireRefusal(JSON.parse(JSON.stringify(bad.refusal)))).toEqual(bad.refusal)
  expect(readWireRefusal({ kind: 'other' })).toBeNull()
  // An answer naming a wire newer than this side speaks is refused too.
  expect(readWireAnswer('console', WIRE.console + 1)).toMatchObject({ ok: false, refusal: { channel: 'console', theirs: WIRE.console + 1 } })
})

function session() {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', socket: net.factory })
  return { chat, net }
}

it('opens with its session wire, and a 1.0.182 server answering without one is wire 1', async () => {
  const { chat, net } = session()
  const ready = chat.ready()
  chat.connect()
  net.latest().open()
  expect(net.latest().sent[0]).toMatchObject({ type: 'session:create', wire: WIRE.session })
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  await expect(ready).resolves.toEqual({ sessionId: 's1' })
  chat.close()
})

it('refuses a server that answers with a session wire it does not speak', async () => {
  const { chat, net } = session()
  const ready = chat.ready()
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1', wire: WIRE.session + 1 })
  await expect(ready).rejects.toThrow(/session wire/)
  expect(chat.state).toMatchObject({ status: 'error', refusal: 'wire' })
  expect(chat.sessionId).toBeUndefined()
  chat.close()
})

it('shows the server refusing its session wire as a typed refusal, without retrying', async () => {
  const { chat, net } = session()
  const ready = chat.ready()
  chat.connect()
  net.latest().open()
  const refusal = agreeWire('session', 'x')
  if (refusal.ok) throw new Error('expected a refusal')
  net.latest().frame({ type: 'session:error', error: refusal.refusal.message, fatal: true, retry: false, wireRefused: refusal.refusal })
  await expect(ready).rejects.toThrow(/session wire/)
  expect(chat.state).toMatchObject({ status: 'error', refusal: 'wire' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(net.sockets).toHaveLength(1)
  chat.close()
})