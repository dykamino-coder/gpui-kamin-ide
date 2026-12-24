// A message is on its way until the CLI has it. Nothing may stop the CLI before
// that: the message would come back to its sender as not sent.
import './session-switch-fixture.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client, text } from '../../../test-support/session-client'
import { expect, it } from 'vitest'
import { createChat, port } from './session-codex-fixture.test-support'

const MESSAGE = 'read @README.md and remember the harbour'

it.each(['claude', 'antigravity'])(
  'a %s chat takes the message first when the effort changes right after it',
  async (engine) => {
    const client = await Client.open(port)
    await createChat(client, { engine })
    client.send({ type: 'session:submitText', data: MESSAGE, submissionId: 'first' })
    client.send({ type: 'session:change-effort', effort: 'low' })
    const settled = await client.next(
      (f) => f.type === 'session:submission' && f.id === 'first' && (f.rejected || f.committed),
      30_000,
    )
    expect(settled).not.toHaveProperty('rejected')
    // The restart that applies the effort goes on with the same conversation.
    const restarted = await client.next((f) => f.type === 'session:restarted' && f.effort === 'low', 30_000)
    await client.next((f) => f.type === 'session:conversation-id' && f.sessionId === restarted.sessionId, 30_000)
    const answer = await client.entry((e) => e.type === 'assistant', 30_000)
    expect(text(answer)).not.toBe('')
    const chats = client.frames.filter((f) => f.type === 'session:conversation-id').map((f) => f.conversationId)
    expect(new Set(chats).size).toBe(1)
    await endTestSessions()
    client.close()
  },
  90_000,
)
