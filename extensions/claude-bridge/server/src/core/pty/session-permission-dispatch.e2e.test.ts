import { beforeEach, expect, it } from 'vitest'
import { Client } from '../../../test-support/session-client'
import { createChat, port } from './session-codex-fixture.test-support'

let client: Client
let created: Awaited<ReturnType<typeof createChat>>
beforeEach(async () => {
  client = await Client.open(port)
  created = await createChat(client, { engine: 'codex' })
  expect(created.type).toBe('session:created')
})

it('replies to permission changes on a fresh Codex session without launch modes', async () => {
  const from = client.frames.length
  client.send({ type: 'session:change-claude-permission-mode', sessionId: created.sessionId, mode: 'default' })
  const reply = await client.next((frame) => frame.type === 'session:claude-permissions', 10_000, from)
  expect(reply).toMatchObject({
    sessionId: created.sessionId,
    available: [],
    reason: 'This engine has no permission modes to change from the chat.',
  })
})
