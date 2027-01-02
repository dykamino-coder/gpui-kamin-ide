// A client that lost its connection right after a Stop is told whether it arrived.
import { expect, it } from 'vitest'
import { Client } from '../../../test-support/session-client'
import { createChat, port } from './session-codex-fixture.test-support'

it('a client that comes back is told the last Stop that arrived, before anything of the turn', async () => {
  const { getSession } = await import('./session-core')
  let client = await Client.open(port)
  const { sessionId } = await createChat(client, { engine: 'codex' })
  const back = async () => {
    client.close()
    await expect.poll(() => getSession(sessionId)?.detachedAt).toBeTruthy()
    client = await Client.open(port)
    return createChat(client, { engine: 'codex', previousSessionId: sessionId })
  }
  expect(await back()).toMatchObject({ sessionId, reattached: true, lastStop: null })
  client.send({ type: 'session:interrupt', stopId: 'first' })
  client.send({ type: 'session:interrupt', stopId: 'second', returnQueue: true })
  // An older client names none: that says nothing of the one before.
  client.send({ type: 'session:interrupt' })
  client.send({ type: 'session:ping' })
  await client.next((f) => f.type === 'session:pong')
  expect(await back()).toMatchObject({ sessionId, reattached: true, lastStop: 'second' })
  await client.end(sessionId)
  client.close()
}, 30_000)
