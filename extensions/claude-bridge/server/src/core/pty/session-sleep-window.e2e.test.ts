// What an opening says of the messages the chat has accepted (sleep-window.ts).
import './session-switch-fixture.test-support'
import { createChat, port, say } from './session-codex-fixture.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client } from '../../../test-support/session-client'
import { expect, it } from 'vitest'

const open = async (conversationId: string, startAsleep = true) => {
  const client = await Client.open(port)
  client.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    cwd: '/work/project',
    conversationId,
    noSpawnOnNotFound: true,
    startAsleep,
  })
  return client
}
/** A chat with one answered turn, its session ended. */
async function conversation() {
  const client = await Client.open(port)
  await createChat(client, { engine: 'codex' })
  await say(client, 'remember the harbour', 'first')
  await client.entry((e) => e.type === 'assistant', 20_000)
  const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
  await endTestSessions()
  client.close()
  return conversationId as string
}
const listed = (client: Client) => client.next((f) => f.type === 'session:submission' && Array.isArray(f.known), 20_000)
it('repeats its list of accepted messages with every opening until a message goes to the engine', async () => {
  const id = await conversation()
  const first = await open(id)
  const { receiptWindow, sessionId, known } = await listed(first)
  expect(known).toEqual([])
  first.close()

  const second = await open(id)
  const again = await listed(second)
  expect(again).toMatchObject({ known: [], receiptWindow })
  expect(again.sessionId).not.toBe(sessionId)
  second.send({ type: 'session:submitText', data: 'one', submissionId: 'one' })
  await second.next((f) => f.type === 'session:submission' && f.id === 'one' && f.state === 'read', 30_000)
  await endTestSessions()
  second.close()

  const third = await listed(await open(id))
  expect(third.receiptWindow).not.toBe(receiptWindow)
}, 90_000)

it.each([true, false])(
  'an opening that starts the engine says the list too, slept before: %s',
  async (slept) => {
    const id = await conversation()
    const before = slept ? await listed(await open(id)) : undefined
    const used = await listed(await open(id, false))
    expect(used.known).toEqual([])
    if (before) expect(used.receiptWindow).toBe(before.receiptWindow)
    await endTestSessions()
    expect((await listed(await open(id))).receiptWindow).not.toBe(used.receiptWindow)
  },
  90_000,
)
