// Idle time counts from the end of the work. Counted from the message, a turn
// longer than the limit left its chat overdue: the chat was stopped as the turn
// ended, before the answer was read (INC-2026-0203).
import './session-switch-fixture.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client, text } from '../../../test-support/session-client'
import { afterEach, expect, it, vi } from 'vitest'
import { getSession } from './session-core'
import { createChat, port, say } from './session-codex-fixture.test-support'
import { sessionPolicyChanged } from './session-policy'
import { sessionWork } from './session-work'
import { startSessionReaper, stopSessionReaper } from './session-reaper'
import type { PtySession } from '../types/pty'

/** What a hook that runs before the message is sent does; undefined: no hook. */
const hook = vi.hoisted(() => ({ run: undefined as ((session: PtySession) => void) | undefined }))
vi.mock('./user-components', async (original) => {
  const real = await original<typeof import('./user-components')>()
  return {
    ...real,
    deliveredInvocation: (...args: Parameters<typeof real.deliveredInvocation>) =>
      hook.run ? Promise.resolve(args[0]).then(hook.run) : real.deliveredInvocation(...args),
  }
})
afterEach(() => {
  hook.run = undefined
  stopSessionReaper()
  vi.unstubAllEnvs()
})

const engines = ['claude', 'codex', 'antigravity']
const quietFor = (session: PtySession, minutes: number) =>
  (session.lastActivityAt = new Date(Date.now() - minutes * 60_000))

/** A chat whose turns last `minutes` with nothing written meanwhile. */
async function chatWithLongTurns(engine: string, minutes: number): Promise<{ client: Client; session: PtySession }> {
  const client = await Client.open(port)
  const { sessionId } = await createChat(client, { engine, history: { mode: 'paged' } })
  const session = getSession(sessionId)!
  const ws = session.ws!
  const send = ws.send.bind(ws) as (...args: unknown[]) => void
  // As the turn starts, in the same tick: the fake turns end within milliseconds.
  ws.send = ((...args: unknown[]) => {
    send(...args)
    const frame = JSON.parse(String(args[0]))
    if (frame.type === 'session:activity' && frame.hookDriven && frame.isWorking) quietFor(session, minutes)
  }) as typeof ws.send
  await say(client, 'remember the harbour', 'first')
  return { client, session }
}

it.each(engines)(
  'a %s chat shows the answer of a long turn before it falls asleep',
  async (engine) => {
    vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '15')
    const { client, session } = await chatWithLongTurns(engine, 20)
    expect(text(await client.entry((e) => e.type === 'assistant', 30_000))).not.toBe('')
    expect(session.hibernating).toBeFalsy()

    quietFor(session, 20)
    sessionPolicyChanged(session.id)
    await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 30_000)
    await endTestSessions()
    client.close()
  },
  90_000,
)

it.each(engines)(
  'a %s chat is not ended as idle when a long turn ends, only once it is idle',
  async (engine) => {
    vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '0')
    // The fake CLI reports its turn in the terminal, as the real one does.
    vi.stubEnv('BRIDGE_FAKE_CLI_PERMISSION_RECEIPTS', '1')
    startSessionReaper()
    const { client, session } = await chatWithLongTurns(engine, 40)
    expect(text(await client.entry((e) => e.type === 'assistant', 30_000))).not.toBe('')
    expect(session.teardown).toBeUndefined()
    expect(getSession(session.id)).toBe(session)

    quietFor(session, 40)
    sessionPolicyChanged(session.id)
    await client.next((f) => f.type === 'session:exit', 30_000)
    await endTestSessions()
    client.close()
  },
  90_000,
)

it.each(engines)(
  'a %s chat answers a message that a hook held longer than the idle time',
  async (engine) => {
    vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '15')
    const client = await Client.open(port)
    const { sessionId } = await createChat(client, { engine, history: { mode: 'paged' } })
    await say(client, 'remember the harbour', 'first')
    const first = await client.entry((e) => e.type === 'assistant', 30_000)
    // The CLI stands at its prompt: only the message itself keeps the chat awake.
    hook.run = (session) => void quietFor(session, 20)
    await say(client, 'and the ships', 'second')
    await client.entry((e) => e.type === 'assistant' && e.uuid !== first.uuid, 30_000)
    expect(client.frames.some((f) => f.hibernation)).toBe(false)
    expect(getSession(sessionId)?.hibernating).toBeFalsy()
    await endTestSessions()
    client.close()
  },
  90_000,
)

it('a ChatGPT chat falls asleep after /status, which starts no turn', async () => {
  vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '15')
  const client = await Client.open(port)
  const { sessionId } = await createChat(client, { engine: 'codex' })
  await say(client, '/status', 'status')
  const session = getSession(sessionId)!
  await vi.waitFor(() => expect(sessionWork(session)).toBeNull(), 30_000)
  quietFor(session, 20)
  sessionPolicyChanged(session.id)
  await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 30_000)
  await endTestSessions()
  client.close()
}, 90_000)
