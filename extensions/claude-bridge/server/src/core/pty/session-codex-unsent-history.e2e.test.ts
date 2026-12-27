// History that could not be written into the ChatGPT thread goes with the next
// message as a hidden block. A message that is not delivered must leave it to
// the one after it: it stayed bound to the undelivered one, or counted as sent.
import { port, createChat, runtimeMod, say, state } from './session-codex-fixture.test-support'
import { switchTo, answerAfter } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import { expect, it, vi } from 'vitest'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import * as lifecycle from '../hooks/bridge-lifecycle'
import { getSession } from './session-manager'
import { codexBinding } from './codex-bindings'

const HISTORY = 'earlier the owner named the number 4217'

/** A ChatGPT chat that still owes its engine the history, as after a native delivery that failed. */
async function owing(client: Client) {
  await createChat(client, { engine: 'claude', cwd: state.home })
  await say(client, '/fake-note 1111', 'note')
  await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 1111', 15_000)
  const { restarted } = await switchTo(client, 'codex', 'gpt-fake')
  expect(restarted.engine).toBe('codex')
  const session = getSession(restarted.sessionId)!
  const owe = () => {
    const manifest = loadManifest(session.conversation!.dir)!
    activeSegment(manifest).pendingContext = HISTORY
    saveManifest(manifest)
  }
  return { session, owe }
}
const receipt = (client: Client, id: string, from: number, state?: string) =>
  client.next((f) => f.type === 'session:submission' && f.id === id && (!state || f.state === state), 10_000, from)

/** The model names the number only when the history came with a message. */
async function recalls(client: Client, id: string): Promise<string> {
  const from = client.frames.length
  await say(client, 'recall 4217', id)
  return text(await answerAfter(client, from, 'recall:'))
}

it.each(['signed out', 'refused by codex', 'blocked by a hook'])(
  'the history of a message %s goes with the next one',
  async (why) => {
    const client = await Client.open(port)
    try {
      const { session, owe } = await owing(client)
      owe()
      if (why === 'signed out') {
        const { account: signIn } = runtimeMod.codexRuntime()
        const account = await signIn.status()
        vi.spyOn(signIn, 'status').mockResolvedValueOnce({ ...account, loggedIn: false })
      } else if (why === 'refused by codex')
        vi.spyOn(codexBinding(session)!.agent, 'send').mockRejectedValueOnce(new Error('turn/start failed'))
      else vi.spyOn(lifecycle, 'runPromptSubmit').mockResolvedValueOnce({ blocked: 'not now', context: [] })
      const from = client.frames.length
      client.send({ type: 'session:submitText', data: 'first', submissionId: 'first' })
      const state = why === 'blocked by a hook' ? 'cancelled' : 'uncertain'
      await receipt(client, 'first', from, state)
      expect(await recalls(client, 'second')).toContain(HISTORY)
    } finally {
      vi.restoreAllMocks()
      client.send({ type: 'session:end' })
      client.close()
    }
  },
  45_000,
)

it('a waiting message that is cancelled leaves the history to the one behind it', async () => {
  vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1')
  const client = await Client.open(port)
  try {
    const { owe } = await owing(client)
    await say(client, '/fake-slow', 'slow')
    await client.next((f) => f.type === 'streaming:entry' && f.entry.message.content[0]?.text?.length > 0)
    owe()
    const from = client.frames.length
    client.send({ type: 'session:submitText', data: 'taken back', submissionId: 'cancelled' })
    client.send({ type: 'session:submitText', data: 'recall 4217', submissionId: 'behind' })
    await receipt(client, 'behind', from, 'queued')
    client.send({ type: 'session:submission-action', id: 'cancelled', action: 'cancel' })
    await receipt(client, 'cancelled', from, 'cancelled')
    client.send({ type: 'session:interrupt' })
    expect(text(await answerAfter(client, from, 'recall:'))).toContain(HISTORY)
  } finally {
    client.send({ type: 'session:end' })
    client.close()
  }
}, 45_000)
