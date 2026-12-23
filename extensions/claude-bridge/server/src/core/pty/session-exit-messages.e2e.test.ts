// An engine that dies must not take the user's unsent messages with it: each
// comes back once, and before the session's exit.
import { afterEach, expect, it, vi } from 'vitest'
import { chat, say, teach } from './session-three-engines.test-support'
import { text } from '../../../test-support/session-client'

type Chat = Awaited<ReturnType<typeof chat>>
const states = (client: Chat, id: string, from = 0) =>
  client.frames.slice(from).filter((f) => f.type === 'session:submission' && f.id === id)
const send = (client: Chat, data: string, submissionId: string) =>
  client.send({ type: 'session:submitText', data, submissionId })
const receipt = (client: Chat, id: string, state: string) =>
  client.next((f) => f.type === 'session:submission' && f.id === id && f.state === state, 20_000)
/** Returned once, as a refusal with its text, before any exit. */
function returnedOnce(client: Chat, id: string, data: string) {
  const back = states(client, id).filter((f) => f.rejected)
  expect(back).toEqual([expect.objectContaining({ state: 'cancelled', text: data })])
  const exit = client.frames.findIndex((f) => f.type === 'session:exit')
  if (exit >= 0) expect(client.frames.indexOf(back[0]!)).toBeLessThan(exit)
  expect(client.entries().some((e) => e.type === 'user' && text(e).includes(data))).toBe(false)
}
afterEach(() => void vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', undefined))

it('antigravity: a message that waits for the turn comes back when the CLI dies', async () => {
  vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1')
  const client = await chat('antigravity')
  await teach(client, 'antigravity', 'first')
  const { sessions } = await import('./session-core')
  const session = [...sessions.values()].at(-1)!
  send(client, 'slow', 'long')
  await vi.waitFor(() => expect(states(client, 'long').at(-1)).toMatchObject({ state: 'read' }), 20_000)
  send(client, 'waiting words', 'waits')
  await receipt(client, 'waits', 'queued')
  process.kill(session.pty.pid, 'SIGKILL')
  await client.next((f) => f.type === 'session:exit', 20_000)
  returnedOnce(client, 'waits', 'waiting words')
  client.close()
}, 60_000)

it('codex: a message sent into the turn is read when its row is stored, and returned when the turn drops it', async () => {
  const client = await chat('codex')
  await say(client, '/fake-busy 1200', 'busy-1')
  send(client, 'taken at the end', 'taken')
  expect(await receipt(client, 'taken', 'sending')).toMatchObject({ cutIn: true })
  await receipt(client, 'taken', 'read')
  const stored = await client.entry((e) => e.type === 'user' && text(e) === 'taken at the end')
  await vi.waitFor(() => expect(states(client, 'taken').at(-1)).toMatchObject({ committed: true, uuid: stored.uuid }))

  await say(client, '/fake-busy', 'busy-2')
  send(client, 'dropped by stop', 'dropped')
  await receipt(client, 'dropped', 'sending')
  await new Promise((resolve) => setTimeout(resolve, 300))
  client.send({ type: 'session:interrupt' })
  await receipt(client, 'dropped', 'cancelled')
  await say(client, 'next one', 'next')
  await client.entry((e) => text(e).startsWith('echo: next one'))
  returnedOnce(client, 'dropped', 'dropped by stop')
  client.send({ type: 'session:end' })
  client.close()
}, 60_000)

// Last: two crashes pause the restarts of this file's app-server.
it('codex: what waits and what codex held in memory both come back when it cannot restart', async () => {
  vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1')
  const client = await chat('codex')
  await say(client, '/fake-crash', 'crash')
  await client.entry((e) => String(e.content).startsWith('Resumed the conversation'))
  await say(client, '/fake-busy', 'busy')
  send(client, 'waiting words', 'waits')
  await receipt(client, 'waits', 'queued')
  send(client, 'fixture crash', 'steered')
  client.send({ type: 'session:submission-action', id: 'steered', action: 'push' })
  await client.next((f) => f.type === 'session:exit', 20_000)
  returnedOnce(client, 'waits', 'waiting words')
  returnedOnce(client, 'steered', 'fixture crash')
  client.close()
}, 60_000)
