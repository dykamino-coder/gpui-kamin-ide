import { state, port, createChat, say } from './session-codex-fixture.test-support'
import { switchTo } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import { describe, expect, it } from 'vitest'

describe('engine switch feedback', () => {
  it.each([
    ['claude', 'codex', 'gpt-fake'],
    ['codex', 'claude', 'claude-sonnet-5-5'],
  ] as const)(
    'names each step of a %s → %s switch before it commits',
    async (from, to, model) => {
      const client = await Client.open(port)
      try {
        expect(await createChat(client, { engine: from, cwd: state.home })).toMatchObject({ engine: from })
        await say(client, from === 'claude' ? '/fake-note 7001' : 'remember 7001', 'p1')
        await client.entry((e) => e.type === 'assistant' && text(e).includes('7001'), 15_000)
        const sw = await switchTo(client, to, model)
        expect(sw.restarted).toMatchObject({ type: 'session:restarted', engine: to })
        const frames = client.frames.slice(sw.from)
        const restartedAt = frames.indexOf(sw.restarted)
        const steps = frames.flatMap((f, i) =>
          f.type === 'session:engine-switch-progress' && i < restartedAt ? [f.step as string] : [],
        )
        expect(steps).toEqual(['handover', 'stopping', 'finishing'])
      } finally {
        client.send({ type: 'session:end' })
        client.close()
      }
    },
    45_000,
  )

  it.each([
    ['claude', 'codex', 'gpt-fake'],
    ['codex', 'claude', 'claude-sonnet-5-5'],
  ] as const)(
    'ends the turn a %s → %s switch cut',
    async (from, to, model) => {
      const client = await Client.open(port)
      try {
        await createChat(client, { engine: from, cwd: state.home })
        client.send({ type: 'session:submitText', data: '/fake-slow', submissionId: 'slow' })
        await client.next((f) => f.type === 'session:activity' && f.isWorking === true)
        const sw = await switchTo(client, to, model)
        const sessionId = sw.restarted.sessionId
        expect(sw.restarted).toMatchObject({ type: 'session:restarted', engine: to })
        await expect
          .poll(() => client.frames.findLast((f) => f.type === 'session:activity' && f.sessionId === sessionId), {
            timeout: 15_000,
          })
          .toMatchObject({ isWorking: false })
      } finally {
        client.send({ type: 'session:end' })
        client.close()
      }
    },
    45_000,
  )

  it('refuses a switch on a socket with no chat by name and keeps the socket', async () => {
    const client = await Client.open(port)
    try {
      client.send({ type: 'session:switch-engine', engine: 'codex', model: 'gpt-fake' })
      expect(await client.next((f) => f.type === 'session:engine-switch-failed' || f.type === 'session:error')).toEqual(
        {
          type: 'session:engine-switch-failed',
          error: 'The chat is not connected to the server yet',
        },
      )
      // Still open: the chat that opens next on it works.
      expect(await createChat(client, { engine: 'claude', cwd: state.home })).toMatchObject({ engine: 'claude' })
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 30_000)
})
