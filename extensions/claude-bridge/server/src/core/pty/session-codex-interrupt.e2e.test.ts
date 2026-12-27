import { expect, it } from 'vitest'
import { Client, text } from '../../../test-support/session-client'
import { createChat, port, say } from './session-codex-fixture.test-support'

it('keeps the unfinished reply once before the stop, live and after a cold resume', async () => {
  const client = await Client.open(port)
  const { sessionId } = await createChat(client, { engine: 'codex' })
  await say(client, '/fake-slow', 'stop-mid-message')
  const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
  const { entry } = await client.next((f) => f.type === 'streaming:entry' && text(f.entry).length > 0)
  const id = entry.message.id
  await client.next((f) => f.type === 'streaming:delta' && f.msgId === id)
  client.send({ type: 'session:interrupt' })
  await client.entry((e) => e.interruptedByUser)
  const shown =
    text(entry) +
    client.frames
      .filter((f) => f.type === 'streaming:delta' && f.msgId === id)
      .map((f) => f.appendText)
      .join('')
  const check = (chat: Client) => {
    const rows = chat.frames.flatMap((f) => (f.type === 'jsonl:entries' ? f.entries : []))
    const replies = rows.filter((e) => e.type === 'assistant')
    expect(replies.map(text)).toEqual([shown])
    expect(replies[0].message.id).toBe(id)
    expect(rows.filter((e) => e.interruptedByUser)).toMatchObject([{ parentUuid: replies[0].uuid }])
  }
  check(client)
  await client.end(sessionId)
  client.close()
  const again = await Client.open(port)
  const resumed = await createChat(again, { type: 'session:resume', conversationId })
  expect(resumed.reattached).not.toBe(true)
  await again.next((f) => f.type === 'jsonl:status' && f.replayComplete)
  check(again)
  await again.end(resumed.sessionId)
  again.close()
}, 30_000)
