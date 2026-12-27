// The submission wire between peers of different releases, against the real
// session server with a scripted Codex: what the server does with a newer
// client's frames, and what it sends a 1.0.179/1.0.180 client.
import { expect, it, vi } from 'vitest'
import { legacyReceiptKeys, legacyStates, refusedWireCases, wireCases } from '@kamin/bridge-submissions/fixtures'
import { createChat, port, rpcCalls, say } from './session-codex-fixture.test-support'
import { getSession } from './session-core'
import { Client } from '../../../test-support/session-client'

async function chat(extra: Record<string, unknown>) {
  const client = await Client.open(port)
  const created = await createChat(client, { engine: 'codex', ...extra })
  expect(created.type).toBe('session:created')
  let closed: number | null = null
  client.ws.once('close', (code) => (closed = code))
  return { client, created, sessionId: created.sessionId as string, closed: () => closed }
}

it('refuses a newer client’s submission frame for that message only and keeps the session', async () => {
  const { client, created, sessionId, closed } = await chat({ submissionWire: 1 })
  expect(created.submissionWire).toBe(1)
  for (const sample of refusedWireCases) {
    const { id, text } = sample.refusal as { id?: string; text?: string }
    const from = client.frames.length
    client.ws.send(sample.json)
    const answer = await client.next(
      (f) => (id !== undefined && f.type === 'session:submission' && f.id === id) || f.type === 'session:error',
      10_000,
      from,
    )
    if (id === undefined) expect(answer, sample.name).toMatchObject({ type: 'session:error', fatal: false })
    else if (sample.refusal.type === 'session:submitText')
      // The sender gets its text back: the client returns it to the composer.
      expect(answer, sample.name).toMatchObject({
        id,
        sessionId,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        warning: expect.stringContaining('Not sent'),
        ...(text === undefined ? {} : { text }),
      })
    else
      expect(answer, sample.name).toMatchObject({
        id,
        sessionId,
        actionRejected: true,
        warning: expect.stringContaining('Not sent'),
      })
    expect(answer.warning ?? answer.error).not.toContain('hello')
  }
  expect(getSession(sessionId)).toBeTruthy()
  // The same socket still delivers a message to the engine.
  const turns = rpcCalls('turn/start').length
  expect(await say(client, 'still here', 'after-refusals')).toMatchObject({ id: 'after-refusals', state: 'read' })
  await vi.waitFor(() => expect(rpcCalls('turn/start').length).toBe(turns + 1))
  expect(closed()).toBeNull()
}, 30_000)

it('serves a 1.0.179/1.0.180 client, which states no format, in the format it reads', async () => {
  const { client, sessionId, closed } = await chat({})
  const addressed = wireCases.find((c) => c.name === 'addressed send with original draft')!
  client.ws.send(addressed.json.replace('"submissionId":"q1"', '"submissionId":"legacy-1"'))
  const read = await client.next(
    (f) => f.type === 'session:submission' && f.id === 'legacy-1' && f.state === 'read',
    20_000,
  )
  expect(read.sessionId).toBe(sessionId)
  const receipts = client.frames.filter((f) => f.type === 'session:submission')
  expect(receipts.some((frame) => Array.isArray(frame.actions))).toBe(true)
  for (const frame of receipts) {
    // These clients ignore extra optional keys; keep their frozen fields/states unchanged.
    const { actions, receiptWindow, ...legacyFrame } = frame
    for (const key of Object.keys(legacyFrame)) expect(legacyReceiptKeys).toContain(key)
    if (actions !== undefined) {
      expect(Array.isArray(actions)).toBe(true)
      for (const action of actions)
        expect(['cancel', 'push', 'interrupt', 'steer', 'close-dialog', 'dismiss']).toContain(action)
    }
    if (receiptWindow !== undefined) expect(typeof receiptWindow).toBe('string')
    if (frame.state !== undefined) expect(legacyStates).toContain(frame.state)
  }
  expect(closed()).toBeNull()
}, 30_000)

it('closes only on a frame that is not a message', async () => {
  const { client, closed } = await chat({ submissionWire: 1 })
  const error = client.next((f) => f.type === 'session:error')
  client.ws.send('{not json')
  expect(await error).toMatchObject({ error: 'Invalid JSON', fatal: true })
  await vi.waitFor(() => expect(closed()).toBe(1011))
}, 30_000)
