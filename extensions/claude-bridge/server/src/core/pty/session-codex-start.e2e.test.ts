import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { Client, text } from '../../../test-support/session-client'
import { state, port, createChat, say, after } from './session-codex-fixture.test-support'

async function install(timeout?: number) {
  const { getUserSyncDir } = await import('../sync/storage')
  const owner = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
  const user = getUserSyncDir(owner)
  fs.mkdirSync(user, { recursive: true })
  const handler = { type: 'command', host: 'local', command: 'read-rules', timeout }
  fs.writeFileSync(
    path.join(user, 'settings.json'),
    JSON.stringify({ hooks: { SessionStart: [{ hooks: [handler] }] } }),
  )
}

const options = () => ({ engine: 'codex', cwd: state.home, codexHookProtocol: 1 })

it('does not keep the first message waiting after a silent hook times out', async () => {
  await install(1)
  const client = await Client.open(port)
  expect((await createChat(client, options())).type).toBe('session:created')
  const submit = say(client, 'hello', 'silent')
  await client.next((f) => f.type === 'hook:execute' && f.event === 'SessionStart')
  await submit
  await client.entry((e) => text(e).startsWith('echo: hello'))
}, 15_000)

it('gives each start to the first model turn, including after compact, clear and resume', async () => {
  await install()
  const client = await Client.open(port)
  const starts: string[] = []
  let release: (() => void) | undefined
  client.ws.on('message', (raw) => {
    const frame = JSON.parse(String(raw))
    if (frame.type !== 'hook:execute' || frame.event !== 'SessionStart') return
    const source = frame.payload.source
    starts.push(source)
    const stdout = JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'RULE-' + source },
    })
    const answer = () =>
      client.send({
        type: 'hook:response',
        requestId: frame.requestId,
        result: { exitCode: 0, outcome: 'success', stdout, stderr: '', durationMs: 1 },
      })
    if (source === 'startup') release = answer
    else answer()
  })
  try {
    const created = await createChat(client, options())
    expect(created.type).toBe('session:created')
    const { getSession } = await import('./session-core')
    const { codexBinding } = await import('./codex-bindings')
    const first = codexBinding(getSession(created.sessionId)!)!.agent.conversationId()
    const check = async (source: string) => {
      const from = client.frames.length
      const sent = say(client, 'recall RULE-' + source, 'check-' + source)
      if (source === 'startup') {
        await client.next((f) => f.type === 'hook:execute' && f.event === 'SessionStart')
        release!()
      }
      await sent
      const reply = await client.entry(
        (e) => after(client, from)(e) && text(e).startsWith('recall:') && text(e).includes('RULE-' + source),
      )
      expect(text(reply)).toBe('recall: RULE-' + source)
    }
    await check('startup')
    const second = client.frames.length
    await say(client, 'recall RULE-startup', 'second')
    const again = await client.entry((e) => after(client, second)(e) && text(e).startsWith('recall:'))
    expect(text(again)).toBe('recall: RULE-startup | recall RULE-startup')
    await say(client, '/compact', 'compact')
    await check('compact')
    await say(client, '/clear', 'clear')
    await check('clear')
    await say(client, '/resume ' + first, 'resume')
    await check('resume')
    expect(starts).toEqual(['startup', 'compact', 'clear', 'resume'])
  } finally {
    client.send({ type: 'session:end' })
    client.close()
  }
}, 30_000)
