// A chat whose engine the administrator switched off: it is read, it goes on with
// another engine, and nothing is written to the engine it had.
import {
  chat,
  claudeSignedIn,
  connect,
  ENGINES,
  knows,
  switchedOff,
  switchTo,
  teach,
  type HostClient,
} from './session-three-engines.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { endTestSessions } from '../../../test-support/end-sessions'
import { text } from '../../../test-support/session-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => claudeSignedIn.record({ loggedIn: true }))
afterEach(async () => {
  switchedOff.clear()
  await endTestSessions()
})

const OPENINGS = {
  'to be used': { configPending: true, history: { mode: 'paged' } },
  'to be read': { startAsleep: true, configPending: true, history: { mode: 'paged' } },
}
const cases = ENGINES.flatMap((engine) =>
  Object.keys(OPENINGS).map((how) => [engine, how as keyof typeof OPENINGS] as const),
)

async function open(conversationId: string, how: keyof typeof OPENINGS): Promise<HostClient> {
  const client = await connect()
  client.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    cwd: '/work/project',
    conversationId,
    noSpawnOnNotFound: true,
    ...OPENINGS[how],
  })
  client.send({ type: 'session:config-ready', hookSyncFailed: false })
  return client
}

it.each(cases)(
  'shows a chat of a switched-off %s opened %s, takes no message for it, and moves it',
  async (from, how) => {
    const first = await chat(from)
    await teach(first, from, 'harbour')
    const ids = first.frames.filter((f) => f.conversationId && /restarted|conversation-id/.test(f.type))
    await endTestSessions()
    first.close()
    switchedOff.add(from)

    const client = await open(ids.at(-1)!.conversationId, how)
    await client.next((f) => f.type === 'session:created')
    client.send({ type: 'session:submitText', data: 'at once', submissionId: 'early' })
    await client.entry((e) => e.type === 'assistant' && text(e).includes('harbour'))
    await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep')

    client.send({ type: 'session:submitText', data: 'anyone there', submissionId: 'refused' })
    await client.next((f) => f.id === 'refused' && f.state === 'cancelled')
    for (const [id, words] of [
      ['early', 'at once'],
      ['refused', 'anyone there'],
    ]) {
      const back = client.frames.filter((f) => f.id === id && f.state === 'cancelled')
      expect(back).toMatchObject([{ text: words, rejected: true }])
      expect(back[0]!.warning).toContain('is disabled by the administrator')
      expect(back[0]!.warning).not.toContain('..')
    }
    // The message brings the reason with it: it is not said a second time, nor for typing alone.
    const asleep = () => client.frames.filter((f) => f.type === 'session:activity' && f.hibernation === 'asleep').length
    const before = asleep()
    client.send({ type: 'session:warm' })
    await vi.waitFor(() => expect(asleep()).toBeGreaterThan(before), 20_000)
    expect(client.frames.filter((f) => f.type === 'session:error' && f.error.includes('could not wake'))).toEqual([])
    expect((await import('./session-core')).getAllSessions()).toEqual([])
    expect(client.frames.filter((f) => f.type === 'session:exit' || f.fatal)).toEqual([])

    const to = ENGINES.find((engine) => engine !== from)!
    await knows(client, to, await switchTo(client, to), 'harbour')
  },
  90_000,
)

/** Rows of the person, each once. */
const prompts = (client: HostClient) =>
  new Set(
    client
      .entries()
      .filter((e) => e.type === 'user')
      .map((e) => e.uuid),
  ).size

describe('an Antigravity chat after its sign-in is gone', () => {
  const token = () =>
    path.join(process.env.BRIDGE_ANTIGRAVITY_HOME!, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  afterEach(async () => {
    delete process.env.FAKE_AGY_STUCK_AUTH
    fs.writeFileSync(token(), 'fake-token')
    ;(await import('./antigravity-home')).observeAntigravitySignIn(true)
  })

  it.each(['claude', 'codex'] as const)(
    'is shown, and goes on with %s with what waits for it, once',
    async (to) => {
      const first = await chat('antigravity')
      await teach(first, 'antigravity', 'harbour')
      const ids = first.frames.filter((f) => f.conversationId && /restarted|conversation-id/.test(f.type))
      await endTestSessions()
      first.close()
      fs.rmSync(token())
      process.env.FAKE_AGY_STUCK_AUTH = '1'
      const id = ids.at(-1)!.conversationId

      const refused = await open(id, 'to be used')
      const reason = await refused.next((f) => f.type === 'session:error')
      expect(reason.error).toContain('not signed in')
      // Before the reason: the socket may close with it.
      const at = refused.frames.indexOf(reason)
      expect(JSON.stringify(refused.frames.slice(0, at).filter((f) => f.type === 'jsonl:entries'))).toContain('harbour')
      refused.close()

      // What the client does with a pick made now: the chat opens asleep, the pick and what waits follow.
      const client = await open(id, 'to be read')
      await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep')
      await client.entry((e) => e.type === 'user')
      const before = prompts(client)
      const moving = switchTo(client, to)
      client.send({ type: 'session:submitText', data: 'it waited', submissionId: 'waited' })
      const session = await moving
      await vi.waitFor(() => expect(prompts(client)).toBe(before + 1), 20_000)
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(prompts(client)).toBe(before + 1)
      await knows(client, to, session, 'harbour')
      expect(client.frames.filter((f) => f.id === 'waited' && f.state === 'cancelled')).toEqual([])
    },
    90_000,
  )
})
