import { createChat, port, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import { expect, it, vi } from 'vitest'

it('keeps one running CLI but counts no client while its socket is gone', async () => {
  const { getAllSessions } = await import('./session-manager')
  const { runtimeDiagnostics } = await import('../server/runtime-diagnostics')
  const counts = () => {
    const { sessionCounts, sockets } = runtimeDiagnostics(getAllSessions())
    return { ...sessionCounts, sockets: sockets.sessionWebSockets }
  }
  const connected = { total: 1, running: 1, attached: 1, detached: 0, sockets: 1 }
  const first = await Client.open(port)
  const created = await createChat(first, { engine: 'codex' })
  expect(created.type).toBe('session:created')
  await say(first, 'before disconnect', 'health-1')
  await first.entry((entry) => text(entry).startsWith('echo: before disconnect'))
  const conversation = await first.next((frame) => frame.type === 'session:conversation-id')
  expect(counts()).toEqual(connected)
  first.close()
  await vi.waitFor(() => expect(counts()).toEqual({ total: 1, running: 1, attached: 0, detached: 1, sockets: 0 }))
  const second = await Client.open(port)
  second.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    conversationId: conversation.conversationId,
  })
  expect(await second.next((frame) => frame.type === 'session:created')).toMatchObject({
    sessionId: created.sessionId,
    reattached: true,
  })
  expect(counts()).toEqual(connected)
  await say(second, 'after reconnect', 'health-2')
  await second.entry((entry) => text(entry).startsWith('echo: after reconnect'))
}, 30_000)
