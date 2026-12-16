// A tab without a conversation names its previous session when its socket comes
// back (session:create previousSessionId): one server session per tab, so a
// dropped connection never leaves an engine running for nobody.
import './session-switch-fixture.test-support'
import { port, createChat } from './session-codex-fixture.test-support'
import { Client } from '../../../test-support/session-client'
import { describe, expect, it } from 'vitest'

/** The engine took the message (the fake Claude CLI is typed into: fallback). */
const taken = { state: expect.stringMatching(/^(read|fallback)$/) }
/** The receipt that settles a message sent to the attached session. */
const say = (client: Client, data: string, id: string) => {
  const from = client.frames.length
  client.send({ type: 'session:submitText', data, submissionId: id })
  return client.next((f) => f.type === 'session:submission' && f.id === id && f.state !== 'sending', 20_000, from)
}

const core = () => import('./session-core')
const running = async () =>
  (await core()).getAllSessions().filter((s) => s.tokenId === 'tid-a' && s.state === 'running').length
const closed = (client: Client) =>
  new Promise<number>((resolve) => client.ws.once('close', (code: number) => resolve(code)))

describe.each(['claude', 'codex'])('a %s tab that reconnects without a conversation', (engine) => {
  it('continues its previous session instead of starting another engine', async () => {
    const { getSession } = await core()
    const first = await Client.open(port)
    const created = await createChat(first, { engine })
    expect(created).toMatchObject({ type: 'session:created', engine })
    const before = await running()
    first.close()
    await expect.poll(() => getSession(created.sessionId)?.detachedAt, { timeout: 10_000 }).toBeTruthy()

    const again = await Client.open(port)
    const back = await createChat(again, { engine, previousSessionId: created.sessionId })
    expect(back).toMatchObject({ type: 'session:created', sessionId: created.sessionId, reattached: true, engine })
    expect(await running()).toBe(before)
    expect(getSession(created.sessionId)?.detachedAt).toBeNull()
    expect(await say(again, 'after the drop', `${engine}-reuse`)).toMatchObject(taken)
    again.send({ type: 'session:end' })
  }, 60_000)

  it('takes the session over from its own half-open socket', async () => {
    const first = await Client.open(port)
    const created = await createChat(first, { engine })
    const before = await running()
    const stolen = closed(first)

    const again = await Client.open(port)
    const back = await createChat(again, { engine, previousSessionId: created.sessionId })
    expect(back).toMatchObject({ sessionId: created.sessionId, reattached: true })
    expect(await stolen).toBe(4003)
    expect(await running()).toBe(before)
    again.send({ type: 'session:end' })
  }, 60_000)

  it('ends the previous session before starting one it cannot serve', async () => {
    const { getSession } = await core()
    const first = await Client.open(port)
    const created = await createChat(first, { engine })
    first.close()
    await expect.poll(() => getSession(created.sessionId)?.detachedAt, { timeout: 10_000 }).toBeTruthy()
    const before = await running()

    const again = await Client.open(port)
    const fresh = await createChat(again, { engine, cwd: '/work/elsewhere', previousSessionId: created.sessionId })
    expect(fresh).toMatchObject({ type: 'session:created' })
    expect(fresh.sessionId).not.toBe(created.sessionId)
    expect(fresh.reattached).toBeUndefined()
    expect(getSession(created.sessionId)?.state ?? 'gone').not.toBe('running')
    expect(await running()).toBe(before)
    again.send({ type: 'session:end' })
  }, 60_000)
})

describe('a previous session another window took over', () => {
  it('stays with that window', async () => {
    const { getSession } = await core()
    const first = await Client.open(port)
    const created = await createChat(first, { engine: 'codex' })
    expect(await say(first, 'start a conversation', 'held-1')).toMatchObject(taken)
    const conversationId = (await first.next((f) => f.type === 'session:conversation-id')).conversationId
    const other = await Client.open(port)
    other.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, conversationId })
    expect(await other.next((f) => f.type === 'session:created')).toMatchObject({
      sessionId: created.sessionId,
      reattached: true,
    })

    const tab = await Client.open(port)
    const fresh = await createChat(tab, { engine: 'codex', previousSessionId: created.sessionId })
    expect(fresh.sessionId).not.toBe(created.sessionId)
    expect(getSession(created.sessionId)).toMatchObject({ state: 'running', detachedAt: null })
    expect(await say(other, 'still mine', 'held-2')).toMatchObject(taken)
    tab.send({ type: 'session:end' })
    other.send({ type: 'session:end' })
  }, 60_000)

  it('ignores an id of another token or of no session', async () => {
    const first = await Client.open(port)
    const created = await createChat(first, { engine: 'codex' })
    const stranger = await Client.open(port)
    stranger.send({
      type: 'session:create',
      token: 'tok-b',
      protocolVersion: 1,
      cwd: '/work/project',
      engine: 'codex',
      previousSessionId: created.sessionId,
    })
    const theirs = await stranger.next((f) => f.type === 'session:created' || f.type === 'session:error')
    expect(theirs.sessionId).not.toBe(created.sessionId)
    const unknown = await Client.open(port)
    const own = await createChat(unknown, { engine: 'codex', previousSessionId: 'no-such-session' })
    expect(own).toMatchObject({ type: 'session:created' })
    expect(own.reattached).toBeUndefined()
    expect(await say(first, 'untouched', 'foreign-1')).toMatchObject(taken)
    for (const client of [first, stranger, unknown]) client.send({ type: 'session:end' })
  }, 60_000)
})
