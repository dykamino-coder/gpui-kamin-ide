// A closed chat opened again is shown asleep: no engine runs to say what it is
// set to. The server says it, or the selector shows the model's defaults.
import { connect, type Engine, ENGINES, say } from './session-three-engines.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { expect, it } from 'vitest'

const START: Record<Engine, { model: string; effort?: string }> = {
  claude: { model: 'claude-opus-5-5', effort: 'low' },
  codex: { model: 'gpt-fake', effort: 'low' },
  // Its level is a part of the model's id.
  antigravity: { model: 'gemini-4-carbon-low' },
}
const common = { token: 'tok-a', protocolVersion: 1, cwd: '/work/project' }

/** The chat as the person finds it after closing its tab. */
async function reopened(engine: Engine, conversationId: string) {
  await endTestSessions()
  const { getAllSessions } = await import('./session-core')
  const client = await connect()
  client.send({ type: 'session:resume', ...common, engine, conversationId, noSpawnOnNotFound: true, startAsleep: true })
  const created = await client.next((f) => f.type === 'session:created', 20_000)
  await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 20_000)
  expect(getAllSessions()).toHaveLength(0)
  return created
}

it.each(ENGINES)(
  'a sleeping %s chat says the model and the effort it was left with',
  async (engine) => {
    const { model } = START[engine]
    const client = await connect()
    client.send({ type: 'session:create', ...common, engine, ...START[engine] })
    await client.next((f) => f.type === 'session:created')
    await say(client, 'remember the harbour', 'first')
    await client.entry((e) => e.type === 'assistant', 20_000)
    const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
    expect(await reopened(engine, conversationId)).toMatchObject({ engine, model, effort: 'low', cliPending: true })

    // The person changed the level while the chat ran, and closed it again.
    const again = await connect()
    again.send({ type: 'session:resume', ...common, engine, conversationId, noSpawnOnNotFound: true })
    expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ engine })
    const from = again.frames.length
    again.send({ type: 'session:change-effort', effort: 'high' })
    await again.next(
      (f) => ['session:restarted', 'session:model-changed'].includes(f.type) && f.effort === 'high',
      20_000,
      from,
    )
    expect(await reopened(engine, conversationId)).toMatchObject({ engine, effort: 'high' })
  },
  90_000,
)

// The turn was stopped, so no answer names the model.
const UNANSWERED: Record<Engine, string> = { claude: '/fake-unanswered', codex: '/fake-slow', antigravity: 'slow' }

it.each(ENGINES)(
  'a new %s chat without an answer goes on with the model and the effort it was created with',
  async (engine) => {
    const client = await connect()
    client.send({ type: 'session:create', ...common, engine, ...START[engine] })
    await client.next((f) => f.type === 'session:created')
    client.send({ type: 'session:submitText', data: UNANSWERED[engine], submissionId: 'first' })
    const { conversationId } = await client.next((f) => f.type === 'session:conversation-id', 20_000)
    await client.entry((e) => e.type === 'user', 20_000)
    expect(await reopened(engine, conversationId)).toMatchObject({ engine, model: START[engine].model, effort: 'low' })
    await endTestSessions()
    const again = await connect()
    again.send({ type: 'session:resume', ...common, engine, conversationId, noSpawnOnNotFound: true })
    expect(await again.next((f) => f.type === 'session:created', 20_000)).toMatchObject({
      engine,
      model: START[engine].model,
      effort: 'low',
    })
  },
  90_000,
)
