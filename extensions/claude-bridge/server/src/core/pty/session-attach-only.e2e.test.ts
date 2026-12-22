// A background tab's own reconnect (session:resume with attachOnly) joins a
// session that still runs and starts none: after a server restart every open
// tab used to start its engine at once.
import './session-switch-fixture.test-support'
import { createChat, port, say } from './session-codex-fixture.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client } from '../../../test-support/session-client'
import { expect, it, vi } from 'vitest'

const running = async () =>
  (await import('./session-core')).getAllSessions().filter((s) => s.state === 'running').length
const resume = async (conversationId: string, extra: Record<string, unknown> = {}) => {
  const client = await Client.open(port)
  client.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    cwd: '/work/project',
    conversationId,
    ...extra,
  })
  const answer = await client.next(
    (f) => ['session:created', 'session:not-running', 'session:error'].includes(f.type),
    20_000,
  )
  return { client, answer }
}
async function conversation() {
  const client = await Client.open(port)
  const created = await createChat(client, { engine: 'codex' })
  await say(client, 'start a conversation', 'first')
  const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
  return { client, created, conversationId: conversationId as string }
}

it('joins the session that still runs', async () => {
  const { created, conversationId } = await conversation()
  const { answer } = await resume(conversationId, { attachOnly: true })
  expect(answer).toMatchObject({ type: 'session:created', sessionId: created.sessionId, reattached: true })
  expect(await running()).toBe(1)
}, 60_000)

it('starts nothing when no session runs; the next ordinary resume starts it', async () => {
  const { conversationId } = await conversation()
  await endTestSessions()
  expect(await running()).toBe(0)
  const { client, answer } = await resume(conversationId, { attachOnly: true })
  expect(answer).toEqual({ type: 'session:not-running' })
  expect(await running()).toBe(0)
  client.close()
  expect((await resume(conversationId)).answer).toMatchObject({ type: 'session:created' })
  expect(await running()).toBe(1)
}, 60_000)

it('starts the session of a chat whose tool task is not finished', async () => {
  const { created, conversationId } = await conversation()
  await endTestSessions()
  const { mcpTasks } = await import('./mcp-tasks')
  const working = vi.spyOn(mcpTasks, 'hasWorkingOwner').mockImplementation((owner) => owner === created.mcpTaskOwner)
  try {
    expect(created.mcpTaskOwner).toEqual(expect.any(String))
    const { answer } = await resume(conversationId, { attachOnly: true, taskOwner: created.mcpTaskOwner })
    expect(answer).toMatchObject({ type: 'session:created' })
  } finally {
    working.mockRestore()
  }
}, 60_000)
