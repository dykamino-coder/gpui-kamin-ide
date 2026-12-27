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

it.each(['failed', 'reported', 'completed', 'finalized'] as const)(
  'keeps only the latest attempt when a reply ends (%s)',
  async (outcome) => {
    const { getSession } = await import('./session-core')
    const { codexBinding } = await import('./codex-bindings')
    const client = await Client.open(port)
    const { sessionId } = await createChat(client, { engine: 'codex' })
    const { agent } = codexBinding(getSession(sessionId)!)!
    const base = { threadId: agent.conversationId()!, turnId: 'retry', at: Date.now() }
    const send = (event: import('@kamin/bridge-contracts/agent-events').AgentEvent) => agent.events.emit(event)
    const delta = { ...base, kind: 'message.assistant.delta', id: 'old', delta: 'old prefix' } as const
    const error = { ...base, kind: 'notice', level: 'error', message: 'fixture failure' } as const
    send({ ...base, kind: 'turn.started' })
    send(delta)
    send({ ...error, willRetry: true })
    send({ ...delta, id: 'new', delta: 'second prefix' })
    if (outcome === 'finalized') send({ ...base, kind: 'message.assistant', id: 'new', text: 'final' })
    if (outcome === 'reported') send({ ...error, willRetry: false })
    const failed = outcome !== 'completed'
    send({
      ...base,
      kind: 'turn.completed',
      status: failed ? 'failed' : 'completed',
      ...(failed ? { error: { message: error.message }, errorReported: outcome === 'reported' } : {}),
    })
    send({ ...base, kind: 'notice', level: 'info', message: 'after turn' })
    await client.entry((e) => e.content === 'after turn')
    const rows = client.frames.flatMap((f) => (f.type === 'jsonl:entries' ? f.entries : []))
    expect(rows.filter((e) => e.type === 'assistant').map(text)).toEqual([
      outcome === 'finalized' ? 'final' : 'second prefix',
    ])
    expect(rows.filter((e) => e.content === error.message).map((e) => e.parentUuid)).toEqual(failed ? ['new'] : [])
    const old = client.frames.filter((f) => f.type === 'streaming:entry' && f.entry.message?.id === 'old')
    expect(old.at(-1)?.entry).toMatchObject({ __streaming: false, message: { content: [] } })
    await client.end(sessionId)
    client.close()
  },
  30_000,
)
