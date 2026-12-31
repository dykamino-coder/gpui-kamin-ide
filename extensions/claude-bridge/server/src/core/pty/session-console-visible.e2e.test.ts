// The real WebSocket and idle policies, with loopback clients and the three fixture engines.
import { createChat, port, say } from './session-enabled-engines.test-support'
import { state } from './session-test-server.test-support'
import { Client } from '../../../test-support/session-client'
import { afterEach, expect, it, vi } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { getSession } from './session-core'
import { decideReap } from './session-reaper'
import { makeRoomForOneMore, hibernationConfig } from './session-hibernation'

afterEach(() => vi.unstubAllEnvs())

it.each(['claude', 'codex', 'antigravity'])(
  'keeps a viewed %s console running, sleeps after hiding, wakes only on request',
  async (engine) => {
    vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '0.02')
    const { idleMs } = hibernationConfig()
    const client = await Client.open(port)
    const { sessionId, consoleVisibility } = await createChat(client, { engine, cwd: state.home })
    expect(consoleVisibility).toBe(1)
    const show = (visible: boolean, id = sessionId) =>
      client.send({ type: 'session:console-visible', sessionId: id, visible })
    show(true)
    const session = getSession(sessionId)!
    await say(client, 'the harbour', 'first')
    await client.entry((e) => e.type === 'assistant', 30_000)
    expect(session.consoleVisible).toBe(true)
    const later = Date.now() + 40 * 60_000
    expect(decideReap(session, later)).toBeNull()
    makeRoomForOneMore(later, { ...hibernationConfig(), maxAwake: 1 })
    show(false, 'previous')
    await delay(idleMs * 2)
    expect(getSession(sessionId)).toBe(session)
    expect(client.frames.some((f) => f.hibernation)).toBe(false)

    const left = Date.now()
    show(false)
    await client.next((f) => f.hibernation === 'asleep', 30_000)
    expect(Date.now() - left).toBeGreaterThanOrEqual(idleMs)
    show(true) // late report about a dead process, not a request to open one
    client.send({ type: 'session:console-request' })
    client.send({ type: 'session:resize', cols: 80, rows: 24 })
    await delay(idleMs)
    expect(client.frames.filter((f) => f.hibernation).map((f) => f.hibernation)).toEqual(['asleep'])

    client.send({ type: 'session:warm' })
    const fresh = await client.next((f) => f.type === 'session:restarted', 30_000)
    show(true, fresh.sessionId)
    await client.next((f) => f.hibernation === 'awake', 30_000)
    await vi.waitFor(() => expect(getSession(fresh.sessionId)?.consoleVisible).toBe(true))
  },
  90_000,
)

it('a client without visibility reports can still sleep and warm its chat', async () => {
  vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '0.02')
  const client = await Client.open(port)
  await createChat(client, { engine: 'claude', cwd: state.home })
  await say(client, 'the harbour', 'first')
  await client.entry((e) => e.type === 'assistant', 30_000)
  await client.next((f) => f.hibernation === 'asleep', 30_000)
  client.send({ type: 'session:warm' })
  await client.next((f) => f.hibernation === 'awake', 30_000)
}, 90_000)
