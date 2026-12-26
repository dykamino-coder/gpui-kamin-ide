// End-to-end: one chat switched between all three engines (session-three-engines.
// test-support.ts). For each engine pair, there and back: what the chat said on
// one engine reaches the other one's own journal or context, and what was said
// there comes back.
import {
  chat,
  claudeSignedIn,
  type HostClient,
  knows,
  MODEL,
  PAIRS,
  switchTo,
  teach,
} from './session-three-engines.test-support'
import { describe, expect, it } from 'vitest'

describe('engine switch there and back keeps the history, for every pair of engines', () => {
  it.each(PAIRS)(
    '%s → %s → back',
    async (first, second) => {
      const client = await chat(first)
      try {
        const tag = `${first.slice(0, 2)}${second.slice(0, 2)}`.toUpperCase()
        await teach(client, first, `${tag}-ONE`)
        let session = await switchTo(client, second)
        await knows(client, second, session, `${tag}-ONE`)
        await teach(client, second, `${tag}-TWO`)
        session = await switchTo(client, first)
        await knows(client, first, session, `${tag}-TWO`)
        await knows(client, first, session, `${tag}-ONE`)
      } finally {
        client.send({ type: 'session:end' })
        client.ws.close()
      }
    },
    120_000,
  )
})

// A switch that does not commit always answers: KaminIDE keeps the chat's
// engine request pending until it hears, and a silent end left it waiting.
describe('every engine switch gets an answer', () => {
  const answer = (client: HostClient, from: number) =>
    client.next((f) => f.type === 'session:restarted' || f.type === 'session:engine-switch-failed', 10_000, from)

  it('when the sign-in check of the joining engine breaks', async () => {
    const client = await chat('codex')
    const engineAuth = await import('../engine/engine-auth')
    engineAuth.setClaudeAuthForTests({
      loggedInWithin: async () => {
        throw new Error('sign-in probe broke')
      },
    } as never)
    try {
      const from = client.frames.length
      client.send({ type: 'session:switch-engine', engine: 'claude', model: MODEL.claude })
      expect(await answer(client, from)).toMatchObject({
        type: 'session:engine-switch-failed',
        error: expect.stringContaining('sign-in probe broke'),
      })
    } finally {
      engineAuth.setClaudeAuthForTests(claudeSignedIn)
      client.send({ type: 'session:end' })
      client.ws.close()
    }
  }, 60_000)

  it('when the chat ends while the switch runs', async () => {
    const client = await chat('claude')
    try {
      const from = client.frames.length
      client.send({ type: 'session:switch-engine', engine: 'codex', model: MODEL.codex })
      client.send({ type: 'session:end' })
      expect(await answer(client, from)).toMatchObject({ type: 'session:engine-switch-failed' })
    } finally {
      client.ws.close()
    }
  }, 60_000)

  it('when the chat ends while the sign-in of the joining engine is checked', async () => {
    const client = await chat('codex')
    const engineAuth = await import('../engine/engine-auth')
    let asked!: () => void
    let answered!: (signedIn: boolean) => void
    const checking = new Promise<void>((resolve) => (asked = resolve))
    engineAuth.setClaudeAuthForTests({
      loggedInWithin: () => {
        asked()
        return new Promise<boolean>((resolve) => (answered = resolve))
      },
    } as never)
    try {
      const from = client.frames.length
      client.send({ type: 'session:switch-engine', engine: 'claude', model: MODEL.claude })
      await checking
      client.send({ type: 'session:end' })
      client.send({ type: 'session:ping' })
      await client.next((f) => f.type === 'session:pong', 10_000, from)
      answered(true)
      expect(await answer(client, from)).toMatchObject({
        type: 'session:engine-switch-failed',
        error: expect.stringContaining('the chat ended'),
      })
    } finally {
      engineAuth.setClaudeAuthForTests(claudeSignedIn)
      client.ws.close()
    }
  }, 60_000)
})
