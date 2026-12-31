// A disconnected chat is read from the server as an opened one would show it, and stays closed:
// no session, no engine, no other client loses it (session-ws-history-read.ts).
import { expect, it, vi } from 'vitest'
import { Client, text } from '../../../test-support/session-client'
import { createChat, port, say } from './session-enabled-engines.test-support'
import { TURN_INTERRUPTED } from './restart-notice'
import { sessionWork } from './session-work'

const TURNS = { claude: '/fake-stream 400 100', codex: '/fake-hang', antigravity: 'slow' }
const running = async () => [...(await import('./session-registry')).sessions.values()]

/** A chat with one whole turn and one under way. */
async function chatInTurn(engine: string, turn: string) {
  const client = await Client.open(port)
  await createChat(client, { engine })
  await say(client, '/fake-note harbour', 'first')
  await client.entry((e) => e.type === 'assistant', 20_000)
  const [session] = await running()
  await vi.waitFor(() => expect(sessionWork(session!)).toBeNull(), 20_000)
  await say(client, turn, 'turn')
  await vi.waitFor(() => expect(sessionWork(session!)).toBe('turn'), 20_000)
  return { client, session: session!, conversationId: (session!.conversation?.id ?? session!.cliConversationId)! }
}
async function read(conversationId: string, token = 'tok-a') {
  const client = await Client.open(port)
  client.send({ type: 'history:read', token, conversationId, history: { mode: 'paged' } })
  return client
}
const whole = (client: Client) => client.next((f) => f.type === 'jsonl:status' && !!f.replayComplete, 20_000)
/** The rows a chat shows: what was said and what stopped it. */
const shown = (client: Client) =>
  client
    .entries()
    .filter((e) => e.type === 'user' || e.type === 'assistant' || e.subtype === TURN_INTERRUPTED)
    .map((e) => (e.subtype ? `${e.subtype}: ${e.content}` : `${e.type}: ${text(e)}`))

it.each(Object.entries(TURNS))(
  '%s: a closed chat is read whole, with what stopped it, and nothing starts',
  async (engine, turn) => {
    const { client, conversationId } = await chatInTurn(engine, turn)
    client.send({ type: 'session:end', handoff: true })
    await client.next((f) => f.type === 'session:closed', 20_000)
    client.ws.close()

    const reader = await read(conversationId)
    await whole(reader)
    await reader.next((f) => f.type === 'jsonl:status' && !!f.segmentIndex, 20_000)
    expect(await running()).toEqual([])
    expect(reader.frames.some((f) => f.type === 'session:created')).toBe(false)
    const rows = shown(reader)
    expect(rows.join('\n')).toContain('chat was closed')
    expect(rows.join('\n')).toContain('harbour')

    // The pages before are asked on the same socket.
    const from = reader.frames.length
    reader.send({ type: 'jsonl:segment-request', fromTs: '', toTs: '', beforePos: 1_000_000, paged: true })
    const page = await reader.next((f) => f.type === 'jsonl:segment-response', 20_000, from)
    expect(page.unavailable).toBeUndefined()
    expect(page.records.length).toBeGreaterThan(0)
    reader.ws.close()

    // The same rows an opening shows.
    const opened = await Client.open(port)
    opened.send({ type: 'session:resume', token: 'tok-a', cwd: '/work/project', conversationId, startAsleep: true })
    await whole(opened)
    expect(shown(opened)).toEqual(rows)
    opened.ws.close()
  },
  90_000,
)

it('a chat that works for another client is read and stays with it', async () => {
  const { client, session, conversationId } = await chatInTurn('codex', TURNS.codex)
  const reader = await read(conversationId)
  await whole(reader)
  expect(shown(reader).join('\n')).toContain('harbour')
  reader.ws.close()
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(await running()).toEqual([session])
  expect(sessionWork(session)).toBe('turn')
  expect(client.ws.readyState).toBe(client.ws.OPEN)
}, 60_000)

it('leaves what an opening is told once to the opening', async () => {
  const { client, conversationId } = await chatInTurn('codex', TURNS.codex)
  client.send({ type: 'session:end', leaving: true })
  await client.next((f) => f.type === 'session:closed', 20_000)
  client.ws.close()
  const reader = await read(conversationId)
  await whole(reader)
  reader.ws.close()
  const opened = await Client.open(port)
  opened.send({ type: 'session:resume', token: 'tok-a', cwd: '/work/project', conversationId, startAsleep: true })
  const list = await opened.next((f) => f.type === 'session:submission' && Array.isArray(f.known), 20_000)
  expect(list).toMatchObject({ turnInterrupted: true })
  opened.ws.close()
}, 60_000)

it('says so when the server has no such chat, and reads none of another user', async () => {
  const { client, conversationId } = await chatInTurn('codex', TURNS.codex)
  const missing = await read('00000000-0000-4000-8000-000000000001')
  await missing.next((f) => f.type === 'session:resume-not-found')
  const foreign = await read(conversationId, 'tok-b')
  await foreign.next((f) => f.type === 'session:resume-not-found')
  expect(foreign.entries()).toEqual([])
  const unknown = await read(conversationId, 'nobody')
  await unknown.next((f) => f.type === 'session:error')
  client.ws.close()
}, 60_000)
