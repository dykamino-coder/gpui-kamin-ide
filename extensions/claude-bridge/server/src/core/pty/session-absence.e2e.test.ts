// The computer of a chat goes away while the agent works (session-absence.ts):
// a short break changes nothing, a longer one ends the turn, and the next
// opening says so. Nothing that waited behind the turn starts by itself.
import { UPDATE_CLOSE_CODE } from '@kamin/bridge-client/protocol'
import { beforeEach, expect, it, vi } from 'vitest'
import { Client, type Frame } from '../../../test-support/session-client'
import { createChat, port, say } from './session-enabled-engines.test-support'
import { TURN_INTERRUPTED } from './restart-notice'
import { streamEntry } from './stream-delivery'
import { sessionWork } from './session-work'

// The message behind the turn waits for its end instead of joining it.
vi.mock('./submission-cut-in', async (original) => ({
  ...(await original<typeof import('./submission-cut-in')>()),
  cutInByDefault: () => false,
}))

const AWAY = 1500
const TURNS = { claude: '/fake-stream 400 100', codex: '/fake-hang', antigravity: 'slow' }
const engines = Object.entries(TURNS)

beforeEach(() => {
  vi.stubEnv('OCB_AWAY_MS', String(AWAY))
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const running = async () => [...(await import('./session-registry')).sessions.values()]
const receipt = (id: string) => (f: Frame) => f.type === 'session:submission' && f.id === id

/** A chat in a long turn with one message waiting behind it. */
async function chatInTurn(engine: string, turn: string) {
  const client = await Client.open(port)
  await createChat(client, { engine })
  await say(client, '/fake-note harbour', 'first')
  await client.entry((e) => e.type === 'assistant', 20_000)
  const [session] = await running()
  await vi.waitFor(() => expect(sessionWork(session!)).toBeNull(), 20_000)
  await say(client, turn, 'turn')
  await vi.waitFor(() => expect(sessionWork(session!)).toBe('turn'), 20_000)
  await say(client, '/fake-note pier', 'waiting')
  return { client, conversationId: (session!.conversation?.id ?? session!.cliConversationId) as string }
}

async function open(conversationId: string) {
  const client = await Client.open(port)
  client.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    cwd: '/work/project',
    conversationId,
    noSpawnOnNotFound: true,
    startAsleep: true,
  })
  return client
}
const list = (client: Client) => client.next((f) => f.type === 'session:submission' && Array.isArray(f.known), 20_000)

async function saysInterrupted(conversationId: string, words: string, returned = true) {
  const back = await open(conversationId)
  expect(await list(back)).toMatchObject({ turnInterrupted: true })
  if (returned)
    expect(await back.next(receipt('waiting'), 20_000)).toMatchObject({ rejected: true, text: '/fake-note pier' })
  const row = await back.entry((e) => e.subtype === TURN_INTERRUPTED, 20_000)
  expect(row.content).toContain(words)
  await wait(500)
  expect(await running()).toEqual([])
  back.ws.close()
  // Told once: the next opening starts afresh.
  expect(await list(await open(conversationId))).not.toHaveProperty('turnInterrupted')
}

it.each(engines)(
  '%s: a computer that stays away ends the turn, and the chat says so when it is back',
  async (engine, turn) => {
    const { client, conversationId } = await chatInTurn(engine, turn)
    client.ws.terminate()
    await wait(AWAY / 2)
    expect(await running()).toHaveLength(1)
    await vi.waitFor(async () => expect(await running()).toEqual([]), { timeout: 20_000, interval: 50 })
    // The scripted Claude CLI has taken the message by then, and confirms none.
    await saysInterrupted(conversationId, 'not connected', engine !== 'claude')
  },
  90_000,
)

it('closing a writing chat ends it and marks the interrupted turn on reopening', async () => {
  const { client, conversationId } = await chatInTurn('claude', '/fake-stream 10 4500')
  await client.entry((e) => JSON.stringify(e).includes('[load turn seq=0'), 20_000)
  // Simulate the stream before the native writer has committed its answer.
  const [live] = await running()
  const partial = 'So far, the last ship has reached the harbour.'
  streamEntry(live!, {
    type: 'assistant',
    uuid: 'preview',
    message: { id: 'msg_partial', role: 'assistant', content: [{ type: 'text', text: partial }] },
    __streaming: true,
  })
  client.send({ type: 'session:end', handoff: true })
  await client.next((f) => f.type === 'session:closed', 20_000)
  expect(await running()).toEqual([])
  client.ws.close()
  const back = await open(conversationId)
  await back.next((f) => f.type === 'jsonl:status' && f.replayComplete, 20_000)
  const notices = back.entries().filter((e) => e.subtype === TURN_INTERRUPTED)
  expect(notices).toHaveLength(1)
  expect(notices[0]!.content).toContain('chat was closed')
  expect(notices[0]!.interruptedPreview).toMatchObject({ id: 'msg_partial', text: partial })
  expect(back.entries().some((e) => e.message?.id === 'msg_partial')).toBe(false)
  expect(await running()).toEqual([])
  back.ws.close()
}, 60_000)

it.each(engines)(
  '%s: an app that closes ends its agent at once',
  async (engine, turn) => {
    vi.stubEnv('OCB_AWAY_MS', '60000')
    const { client, conversationId } = await chatInTurn(engine, turn)
    client.send({ type: 'session:end', leaving: true })
    await client.next((f) => f.type === 'session:closed', 20_000)
    expect(await running()).toEqual([])
    client.ws.close()
    await saysInterrupted(conversationId, 'app was closed')
  },
  90_000,
)

it.each(engines)(
  '%s: a break shorter than that changes nothing',
  async (engine, turn) => {
    const allowed = 5000 // the way back takes a second on a busy machine
    vi.stubEnv('OCB_AWAY_MS', String(allowed))
    const { client, conversationId } = await chatInTurn(engine, turn)
    client.ws.terminate()
    await wait(AWAY / 2)
    const back = await open(conversationId)
    await back.next((f) => f.type === 'session:created', 20_000)
    await wait(allowed * 1.2)
    expect(await running()).toHaveLength(1)
    expect(back.frames.some((f) => f.turnInterrupted || (receipt('waiting')(f) && f.rejected))).toBe(false)
  },
  90_000,
)

it('an app that restarts for an update has more time', async () => {
  const { client } = await chatInTurn('codex', TURNS.codex)
  client.ws.close(UPDATE_CLOSE_CODE)
  await wait(AWAY * 2)
  expect(await running()).toHaveLength(1)
}, 90_000)

it('a chat at rest keeps its process, until it works with nobody there', async () => {
  const client = await Client.open(port)
  await createChat(client, { engine: 'codex' })
  await say(client, '/fake-note harbour', 'first')
  await client.entry((e) => e.type === 'assistant', 20_000)
  await vi.waitFor(async () => expect((await running())[0]!.agentInput!.liveWork!()).toBeNull(), 20_000)
  client.ws.terminate()
  await wait(AWAY * 2)
  const [session] = await running()
  expect(session).toBeDefined()
  session!.lastActivityAt = new Date()
  await vi.waitFor(async () => expect(await running()).toEqual([]), { timeout: 10_000, interval: 50 })
}, 90_000)

it('a client without files or commands of its own is not missed', async () => {
  const { client } = await chatInTurn('codex', TURNS.codex)
  const [session] = await running()
  session!.host = { tools: [], platform: 'unknown', place: 'a page' }
  client.ws.terminate()
  await wait(AWAY * 2)
  expect(await running()).toHaveLength(1)
}, 90_000)

it('a question to the person keeps the chat', async () => {
  const { client } = await chatInTurn('codex', TURNS.codex)
  const [session] = await running()
  session!.pendingElicitations.set('question', {} as never)
  client.ws.terminate()
  await wait(AWAY * 2)
  expect(await running()).toHaveLength(1)
  session!.pendingElicitations.clear()
}, 90_000)
