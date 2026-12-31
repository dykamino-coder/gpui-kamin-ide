// A message is on its way until the CLI has it. Nothing may stop the CLI before
// that: the message would come back to its sender as not sent (INC-2026-0203).
import { createChat, port } from './session-enabled-engines.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client, type Frame, text } from '../../../test-support/session-client'
import { expect, it } from 'vitest'

const messages = {
  'an @-mention': 'read @README.md and remember the harbour',
  'a slash command': '/fake-note harbour',
  'an attachment': 'remember this picture\nC:\\work\\harbour.png',
}
const effort: Frame = { type: 'session:change-effort', effort: 'low' }
const cases = (['claude', 'antigravity'] as const).flatMap((engine) =>
  Object.keys(messages).flatMap((message) => [
    { engine, message, setting: 'effort', change: effort },
    {
      engine,
      message,
      setting: 'model',
      change: {
        type: 'session:change-model',
        model: engine === 'antigravity' ? 'gemini-4-carbon-high' : 'claude-opus-5-5',
      },
    },
  ]),
)

async function sendsThenChanges(engine: string, message: string, change: Frame): Promise<Client> {
  const client = await Client.open(port)
  await createChat(client, { engine, ...(engine === 'antigravity' && { model: 'gemini-4-neon-high' }) })
  client.send({ type: 'session:submitText', data: messages[message as keyof typeof messages], submissionId: 'first' })
  client.send(change)
  const left = await client.next(
    (f) => f.type === 'session:submission' && f.id === 'first' && (f.rejected || f.committed || f.state === 'read'),
    30_000,
  )
  expect(left).not.toHaveProperty('rejected')
  return client
}

it.each(cases)(
  '$engine: $message is answered before the change of $setting takes effect',
  async ({ engine, message, setting, change }) => {
    const client = await sendsThenChanges(engine, message, change)
    const applied = await client.next(
      (f) => f.type === 'session:restarted' || (f.type === 'session:model-changed' && f.inPlace),
      30_000,
    )
    if (setting === 'effort') expect(applied.effort).toBe(change.effort)
    else expect(applied.model).toBe(change.model)
    if (applied.type === 'session:restarted')
      await client.next((f) => f.type === 'session:conversation-id' && f.sessionId === applied.sessionId, 30_000)
    expect(text(await client.entry((e) => e.type === 'assistant', 30_000))).not.toBe('')
    const chats = client.frames.filter((f) => f.type === 'session:conversation-id').map((f) => f.conversationId)
    expect(new Set(chats).size).toBe(1)
    await endTestSessions()
    client.close()
  },
  90_000,
)

it.each([
  { message: 'an @-mention', setting: 'effort', change: effort },
  { message: 'an attachment', setting: 'model', change: { type: 'session:change-model', model: 'gpt-fake-mini' } },
])(
  'codex: $message is answered when the $setting changes right after it',
  async ({ message, change }) => {
    const client = await sendsThenChanges('codex', message, change)
    expect(text(await client.entry((e) => e.type === 'assistant', 30_000))).not.toBe('')
    await client.next((f) => f.type === 'session:model-changed', 30_000)
    await endTestSessions()
    client.close()
  },
  90_000,
)
