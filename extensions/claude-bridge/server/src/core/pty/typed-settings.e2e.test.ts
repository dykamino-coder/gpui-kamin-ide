// `/model` and `/effort` sent as a message over the real session WebSocket:
// the chat restarts its CLI with the pick, as from the selector, and the CLI
// never gets the command.
import { expect, it, vi } from 'vitest'
import { chat, say, teach, type HostClient } from './session-three-engines.test-support'

const answer = async (client: HostClient, text: string, id: string) => {
  const from = client.frames.length
  client.send({ type: 'session:submitText', data: text, submissionId: id })
  const receipt = await client.next(
    (f) => f.type === 'session:submission' && f.id === id && f.localResponse !== undefined,
    20_000,
    from,
  )
  return { from, text: receipt.localResponse as string }
}
const restarted = (client: HostClient, from: number) => client.next((f) => f.type === 'session:restarted', 30_000, from)

it('claude: a typed model and effort restart this chat with them, and the chat goes on', async () => {
  const client = await chat('claude')
  await teach(client, 'claude', 'first')
  const { getSession } = await import('./session-core')

  const model = await answer(client, '/model haiku', 'typed-model')
  expect(model.text).toContain('Model of this chat: Haiku 5.5')
  expect(await restarted(client, model.from)).toMatchObject({ model: 'claude-haiku-5-5' })

  const effort = await answer(client, '/effort low', 'typed-effort')
  expect(effort.text).toContain('Reasoning effort of this chat: low')
  const last = await restarted(client, effort.from)
  expect(last).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
  expect(getSession(last.sessionId)).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })

  await teach(client, 'claude', 'second')
  const typed = JSON.stringify(client.entries())
  expect(typed).toContain('second')
  expect(typed).not.toContain('/model haiku')
  expect(typed).not.toContain('/effort low')
  client.close()
}, 90_000)

it('claude: a model id Bridge does not list starts this chat with it', async () => {
  const client = await chat('claude')
  await teach(client, 'claude', 'before')
  const { from, text } = await answer(client, '/model claude-nova-7', 'newer')
  expect(text).toContain('not in the model list of Bridge')
  expect(await restarted(client, from)).toMatchObject({ model: 'claude-nova-7' })
  await teach(client, 'claude', 'after')
  client.close()
}, 60_000)

it('claude: an unknown model leaves the running CLI alone', async () => {
  const client = await chat('claude')
  await teach(client, 'claude', 'kept')
  const { from, text } = await answer(client, '/model opuss', 'typo')
  expect(text).toContain('was not recognized')
  await say(client, '/fake-note after', 'after')
  expect(client.frames.slice(from).some((f) => f.type === 'session:restarted')).toBe(false)
  client.close()
}, 60_000)

it('antigravity: a model typed during a turn is taken when the turn ends', async () => {
  vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1')
  const client = await chat('antigravity')
  await teach(client, 'antigravity', 'first')
  await say(client, 'slow', 'long')
  const waiting = await answer(client, '/model fake-pro-low', 'typed-during-turn')
  expect(waiting.text).toContain('once the current work ends')
  expect(client.frames.slice(waiting.from).some((f) => f.type === 'session:restarted')).toBe(false)
  client.send({ type: 'session:interrupt' })
  expect(await restarted(client, waiting.from)).toMatchObject({ model: 'fake-pro-low', effort: 'low' })
  client.close()
}, 90_000)
