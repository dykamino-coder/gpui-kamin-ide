import { port, createChat, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import { expect, it } from 'vitest'

it('resends the Codex usage row when an existing chat attaches to another socket', async () => {
  const client = await Client.open(port)
  const created = await createChat(client, { engine: 'codex' })
  expect(created.type).toBe('session:created')
  await say(client, 'usage before attach', 'usage-1')
  await client.entry((entry) => text(entry).startsWith('echo: usage before attach'))
  const conversation = await client.next((frame) => frame.type === 'session:conversation-id')
  const before = await client.next((frame) => frame.type === 'session:usage' && frame.usage.engine === 'codex')
  const again = await Client.open(port)
  again.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    conversationId: conversation.conversationId,
  })
  expect(await again.next((frame) => frame.type === 'session:created')).toMatchObject({
    sessionId: created.sessionId,
    reattached: true,
  })
  const replay = await again.next((frame) => frame.type === 'session:usage')
  expect(replay.usage).toMatchObject({ engine: 'codex', windows: before.usage.windows })
}, 30_000)
