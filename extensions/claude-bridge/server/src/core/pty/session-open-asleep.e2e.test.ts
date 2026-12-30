// A sleeping chat opened to be read (session:resume with startAsleep) shows its
// history and starts no engine; the first act in it starts one, once.
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { createChat, port, say } from './session-enabled-engines.test-support'
import { switchTo } from './session-switch-fixture.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client, text } from '../../../test-support/session-client'
import { expect, it, vi } from 'vitest'

const sessions = async () => (await import('./session-core')).getAllSessions()
const open = async (conversationId: string, extra: Record<string, unknown> = {}) => {
  const client = await Client.open(port)
  client.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    cwd: '/work/project',
    conversationId,
    noSpawnOnNotFound: true,
    startAsleep: true,
    ...extra,
  })
  return client
}
const asleep = (client: Client) =>
  client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 20_000)
/** A chat of `engine` with one answered turn, its session ended. */
async function conversation(engine: string, words: string) {
  const client = await Client.open(port)
  await createChat(client, { engine })
  await say(client, words, 'first')
  await client.entry((e) => e.type === 'assistant', 20_000)
  const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
  await endTestSessions()
  client.close()
  return conversationId as string
}

it('shows seven sleeping chats without starting an engine', async () => {
  const id = await conversation('codex', 'remember the harbour')
  const chats = await Promise.all(Array.from({ length: 7 }, () => open(id)))
  for (const chat of chats) {
    await asleep(chat)
    await chat.entry((e) => e.type === 'user' && text(e) === 'remember the harbour')
  }
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(await sessions()).toHaveLength(0)
}, 60_000)

// The scripted Claude and Antigravity CLIs write their own words for a message, so its row is counted, not read.
const turns = (client: Client) =>
  new Set(
    client
      .entries()
      .filter((e) => e.type === 'user')
      .map((e) => e.uuid),
  ).size
it.each(['claude', 'codex', 'antigravity'])(
  'starts a %s chat once at the first message',
  async (engine) => {
    const id = await conversation(engine, 'remember the harbour')
    const chat = await open(id)
    await asleep(chat)
    await chat.entry((e) => e.type === 'user')
    expect(await sessions()).toHaveLength(0)

    const from = chat.frames.length
    // Typing warms the chat; both messages are sent while its engine starts.
    chat.send({ type: 'session:warm' })
    chat.send({ type: 'session:submitText', data: 'one', submissionId: 'one' })
    chat.send({ type: 'session:submitText', data: 'two', submissionId: 'two' })
    await chat.next((f) => f.type === 'session:restarted', 30_000, from)
    await vi.waitFor(() => expect(turns(chat)).toBeGreaterThanOrEqual(3), 20_000)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(turns(chat)).toBe(3) // the stored one, then each message once
    expect(await sessions()).toHaveLength(1)
    expect(chat.frames.filter((f) => f.type === 'session:restarted')).toHaveLength(1)
    expect(
      chat.frames.filter((f) => ['session:error', 'session:exit'].includes(f.type) || f.state === 'cancelled'),
    ).toEqual([])
  },
  90_000,
)
it.each(['claude', 'codex', 'antigravity'])(
  'opens a visible %s console without submitting a turn, even with another warm from typing',
  async (engine) => {
    const id = await conversation(engine, 'remember the harbour')
    const chat = await open(id)
    await asleep(chat)
    await chat.entry((e) => e.type === 'user')
    const from = chat.frames.length
    chat.send({ type: 'session:warm' })
    chat.send({ type: 'session:warm' })
    await chat.next((f) => f.type === 'session:restarted', 30_000, from)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(turns(chat)).toBe(1)
    expect(await sessions()).toHaveLength(1)
    expect(chat.frames.filter((f) => f.type === 'session:restarted')).toHaveLength(1)
  },
  90_000,
)

it('keeps a model change and a message made while the engine starts', async () => {
  const id = await conversation('codex', 'remember the harbour')
  const chat = await open(id)
  await asleep(chat)
  const from = chat.frames.length
  chat.send({ type: 'session:warm' })
  const switched = switchTo(chat, 'claude', 'sonnet')
  chat.send({ type: 'session:submitText', data: 'after the switch', submissionId: 'after' })
  await switched
  await chat.next((f) => f.type === 'session:restarted' && f.model === 'sonnet', 30_000, from)
  await vi.waitFor(() => expect(turns(chat)).toBeGreaterThan(1), 20_000)
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(turns(chat)).toBe(2)
  expect(await sessions()).toHaveLength(1)
}, 90_000)

it('reads older pages and the segment index of an asleep chat without an engine', async () => {
  const id = await conversation('codex', 'remember the harbour')
  const chat = await open(id)
  await asleep(chat)
  const last = await chat.entry((e) => e.type === 'assistant')
  await chat.next((f) => f.type === 'jsonl:status' && f.segmentIndex)
  chat.send({ type: 'jsonl:segment-request', fromTs: '', toTs: '', paged: true, beforePos: last._pos })
  const page = await chat.next((f) => f.type === 'jsonl:segment-response')
  expect(page.records.map(text)).toContain('remember the harbour')
  expect(page.records.some((e: { _pos: number }) => e._pos >= last._pos)).toBe(false)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(await sessions()).toHaveLength(0)
}, 60_000)

it.each(
  ['claude', 'codex', 'antigravity'].flatMap((engine) => [
    [engine, 'wakes', true] as const,
    [engine, 'is opened to be used', false] as const,
  ]),
)(
  'reads the file of a %s chat that %s before its engine takes input',
  async (engine, _how, startAsleep) => {
    const id = await conversation(engine, 'remember the harbour')
    // The engine cannot start: it waits for the upload of the hooks.
    const chat = await open(id, { configPending: true, configOnAttach: true, startAsleep })
    const last = await chat.entry((e) => e.type === 'assistant')
    if (startAsleep) {
      await asleep(chat)
      chat.send({ type: 'session:warm' })
      await chat.next((f) => f.type === 'session:activity' && f.hibernation === 'waking')
    }
    chat.send({ type: 'jsonl:segment-request', fromTs: '', toTs: '', paged: true, beforePos: last._pos })
    const page = await chat.next((f) => f.type === 'jsonl:segment-response')
    expect(page.records.some((e: { type: string }) => e.type === 'user')).toBe(true)
    chat.send({ type: 'jsonl:download-request', transferId: 'copy' })
    const copy = await chat.next((f) => f.type === 'jsonl:download-response' && f.transferId === 'copy')
    expect(copy.content).toContain('"user"')
    chat.send({ type: 'engine:models', engine: 'codex', token: 'tok-a' })
    await chat.next((f) => f.type === 'engine:models')
    expect(await sessions()).toHaveLength(0)
    const snapshot = await fetch(`http://127.0.0.1:${port}/api/sync/${tokenHash('tok-a')}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-a', 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectPath: '/work/project', plugins: {} }),
    })
    expect(snapshot.status, await snapshot.text()).toBe(200)
    // The start goes on, and the running chat answers the same way.
    chat.send({ type: 'session:config-ready', hookSyncFailed: false, codexHookProtocol: 1 })
    chat.send({ type: 'session:submitText', data: 'one', submissionId: 'one' })
    await vi.waitFor(() => expect(turns(chat)).toBeGreaterThan(1), 30_000)
    const from = chat.frames.length
    chat.send({ type: 'jsonl:segment-request', fromTs: '', toTs: '', paged: true, beforePos: last._pos })
    const again = await chat.next((f) => f.type === 'jsonl:segment-response', 10_000, from)
    expect(again.records.map(text)).toEqual(page.records.map(text))
  },
  90_000,
)

it('downloads the transcript of an asleep chat without an engine', async () => {
  const id = await conversation('codex', 'remember the harbour')
  const chat = await open(id)
  await asleep(chat)
  await chat.entry((e) => e.type === 'assistant')
  chat.send({ type: 'jsonl:download-request', transferId: 'copy' })
  const copy = await chat.next((f) => f.type === 'jsonl:download-response' && f.transferId === 'copy')
  expect(copy.content).toContain('remember the harbour')
  chat.send({ type: 'jsonl:download-request', transferId: 'agent', agentId: 'missing' })
  await chat.next((f) => f.type === 'jsonl:download-response' && f.transferId === 'agent' && f.error)
  expect(await sessions()).toHaveLength(0)
}, 60_000)

it('delivers a message with an attachment that woke the chat once', async () => {
  const id = await conversation('codex', 'remember the harbour')
  const chat = await open(id)
  await asleep(chat)
  const original = { text: 'look', attachments: [{ path: '/work/input.txt', name: 'input.txt', ext: 'txt' }] }
  chat.send({
    type: 'session:submitText',
    data: 'look @/work/input.txt',
    submissionId: 'file',
    submissionContext: { original },
  })
  await chat.entry((e) => e.type === 'user' && text(e).includes('/work/input.txt'), 30_000)
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(turns(chat)).toBe(2)
  expect(await sessions()).toHaveLength(1)
}, 60_000)

it('waits for the hook upload before the first start, not before the history', async () => {
  const id = await conversation('codex', 'remember the harbour')
  const chat = await open(id, { configPending: true, configOnAttach: true })
  await asleep(chat)
  await chat.entry((e) => e.type === 'user' && text(e) === 'remember the harbour')
  const from = chat.frames.length
  chat.send({ type: 'session:submitText', data: 'one', submissionId: 'one' })
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(await sessions()).toHaveLength(0)
  chat.send({ type: 'session:config-ready', hookSyncFailed: false, codexHookProtocol: 1 })
  await chat.next((f) => f.type === 'session:restarted', 30_000, from)
  await chat.entry((e) => e.type === 'user' && text(e) === 'one', 20_000)
}, 60_000)

it('joins a session that runs, and starts a chat whose tool task is not finished', async () => {
  const first = await Client.open(port)
  const created = await createChat(first, { engine: 'codex' })
  await say(first, 'start', 'first')
  const { conversationId } = await first.next((f) => f.type === 'session:conversation-id')
  const joined = await open(conversationId)
  expect(await joined.next((f) => f.type === 'session:created')).toMatchObject({
    sessionId: created.sessionId,
    reattached: true,
  })
  await endTestSessions()

  const { mcpTasks } = await import('./mcp-tasks')
  const working = vi.spyOn(mcpTasks, 'hasWorkingOwner').mockReturnValue(true)
  try {
    const chat = await open(conversationId, { taskOwner: 'owner' })
    await chat.next((f) => f.type === 'session:created', 20_000)
    expect(await sessions()).toHaveLength(1)
  } finally {
    working.mockRestore()
  }
}, 60_000)

it('opens its own chat for a client that holds the id of a Bridge side file', async () => {
  const id = await conversation('codex', 'remember the harbour')
  const chat = await open(`${id}.jsonl.bridge-notices`)
  await asleep(chat)
  await chat.entry((e) => e.type === 'user' && text(e) === 'remember the harbour')
  expect(await chat.next((f) => f.type === 'session:conversation-id')).toMatchObject({ conversationId: id })
}, 60_000)

it('says that a conversation is gone, as any resume does', async () => {
  const chat = await open('00000000-0000-4000-8000-000000000000')
  await chat.next((f) => f.type === 'session:resume-not-found', 10_000)
  expect(await sessions()).toHaveLength(0)
}, 30_000)
