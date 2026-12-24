// A chat that wakes goes on from the records the client shows. The server does
// not send them again, so the client must not drop them: the browser workspace
// has no copy on disk and showed an empty chat after its next page load.
import './session-switch-fixture.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client, text } from '../../../test-support/session-client'
import { afterEach, expect, it, vi } from 'vitest'
import { getSession } from './session-core'
import { sessionPolicyChanged } from './session-policy'
import { createChat, port, say } from './session-codex-fixture.test-support'

afterEach(() => vi.unstubAllEnvs())

/** What a client that keeps records only in memory shows after these frames. */
function shown(client: Client): string[] {
  const records = new Map<string, string>()
  for (const frame of client.frames) {
    const forgets =
      (frame.type === 'session:restarted' && frame.historyKept !== true) ||
      (frame.type === 'jsonl:status' && frame.compacted === true)
    if (forgets) records.clear()
    if (frame.type !== 'jsonl:entries') continue
    for (const entry of frame.entries)
      if (['user', 'assistant'].includes(entry.type)) records.set(entry.uuid, text(entry))
  }
  return [...records.values()]
}
const asleep = (client: Client) =>
  client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 30_000)

/** The first message of a sleeping chat wakes it; everything shown before stays. */
async function wakes(client: Client): Promise<void> {
  const before = shown(client)
  expect(before.length).toBeGreaterThanOrEqual(2)
  const from = client.frames.length
  await say(client, 'after the sleep', 'second')
  const restarted = await client.next((f) => f.type === 'session:restarted', 30_000, from)
  expect(restarted.historyKept).toBe(true)
  await vi.waitFor(() => expect(shown(client).length).toBeGreaterThanOrEqual(before.length + 2), 30_000)
  expect(shown(client).slice(0, before.length)).toEqual(before)
}

it.each(['claude', 'codex', 'antigravity'])(
  'a %s chat that fell asleep keeps its messages when it wakes',
  async (engine) => {
    vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '15')
    const client = await Client.open(port)
    const { sessionId } = await createChat(client, { engine, history: { mode: 'paged' } })
    await say(client, 'remember the harbour', 'first')
    await client.entry((e) => e.type === 'assistant', 30_000)
    // Idle by the clock only once the answer is here: a short limit instead let
    // a loaded machine put the chat to sleep before it had read the answer.
    getSession(sessionId)!.lastActivityAt = new Date(Date.now() - 20 * 60_000)
    sessionPolicyChanged(sessionId)
    await asleep(client)
    await wakes(client)
    await endTestSessions()
    client.close()
  },
  90_000,
)

it.each(['claude', 'codex', 'antigravity'])(
  'a %s chat opened to be read keeps its messages when it starts',
  async (engine) => {
    const writer = await Client.open(port)
    await createChat(writer, { engine })
    await say(writer, 'remember the harbour', 'first')
    await writer.entry((e) => e.type === 'assistant', 30_000)
    const { conversationId } = await writer.next((f) => f.type === 'session:conversation-id')
    await endTestSessions()
    writer.close()

    const client = await Client.open(port)
    client.send({
      type: 'session:resume',
      token: 'tok-a',
      protocolVersion: 1,
      cwd: '/work/project',
      conversationId,
      noSpawnOnNotFound: true,
      startAsleep: true,
      history: { mode: 'paged' },
    })
    await asleep(client)
    await client.entry((e) => e.type === 'assistant', 30_000)
    await wakes(client)
    await endTestSessions()
    client.close()
  },
  90_000,
)
