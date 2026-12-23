// A chat of several engines whose conversation.json is gone, for every pair of
// engines: it opens on the engine it was on, and the whole conversation reaches
// the engine that answers next, also when the user picks another engine before
// the first message.
import {
  chat,
  type HostClient,
  connect,
  type Engine,
  ENGINES,
  knows,
  PAIRS,
  say,
  switchTo,
  teach,
} from './session-three-engines.test-support'
import { state } from './session-test-server.test-support'
import { text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const files = (name: string): string[] =>
  fs
    .readdirSync(state.home, { recursive: true })
    .map((file) => path.join(state.home, String(file)))
    .filter((file) => path.basename(file) === name)

async function end(client: HostClient): Promise<void> {
  const { sessions } = await import('./session-core')
  const { sessionId } = client.frames.findLast((f) => ['session:created', 'session:restarted'].includes(f.type))!
  client.send({ type: 'session:end' })
  await expect.poll(() => sessions.has(sessionId), { timeout: 15_000 }).toBe(false)
  client.ws.close()
}

/** A chat that began on `began`, went on on `last` and lost its
 *  conversation.json, alone or with the directory it is in. */
async function lostList(
  began: Engine,
  last: Engine,
  tag: string,
  lost: 'file' | 'directory',
): Promise<{ id: string; log: string }> {
  const known = new Set(files('conversation.json'))
  const client = await chat(began)
  await teach(client, began, `${tag}-ONE`)
  await switchTo(client, last)
  await teach(client, last, `${tag}-TWO`)
  await end(client)
  const [manifest, ...others] = files('conversation.json').filter((file) => !known.has(file))
  expect(others).toEqual([])
  const { id } = JSON.parse(fs.readFileSync(manifest!, 'utf8')) as { id: string }
  fs.rmSync(lost === 'file' ? manifest! : path.dirname(manifest!), { recursive: true })
  ;(await import('../conversation/manifest')).resetManifestCacheForTests()
  return { id, log: files(`${id}.jsonl`)[0]! }
}

async function reopen(
  id: string,
  engine: Engine,
  startAsleep: boolean,
): Promise<{ client: HostClient; session: string }> {
  const client = await connect()
  client.send({
    type: 'session:resume',
    token: 'tok-a',
    protocolVersion: 1,
    conversationId: id,
    cwd: '/work/project',
    startAsleep,
  })
  const opened = await client.next((f) => f.type === 'session:created' || f.type === 'session:error')
  expect(opened).toMatchObject({ type: 'session:created', engine })
  return { client, session: opened.sessionId }
}

it.each(PAIRS)(
  '%s joins before the first message to a chat that was on %s',
  async (next, last) => {
    const tag = `LOST${next.slice(0, 2)}${last.slice(0, 2)}`.toUpperCase()
    const { id, log } = await lostList(next, last, tag, 'file')
    // The repair of a Claude transcript would rewrite this row.
    const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
    const picture = [{ type: 'image', source: { type: 'url', url } }]
    const row = { type: 'user', uuid: `picture-${tag}`, parentUuid: null, message: { role: 'user', content: picture } }
    fs.appendFileSync(log, `${JSON.stringify(row)}\n`)
    const before = fs.readFileSync(log, 'utf8')
    const { client } = await reopen(id, last, true)
    const session = await switchTo(client, next)
    await knows(client, next, session, `${tag}-ONE`)
    await knows(client, next, session, `${tag}-TWO`)
    await end(client)
    // Nothing was written into the conversation again or taken from it.
    const after = fs.readFileSync(log, 'utf8')
    expect(after.startsWith(before)).toBe(true)
    const added = after.slice(before.length).trim().split('\n')
    const asked = added.map((line) => JSON.parse(line)).filter((entry) => entry.type === 'user')
    expect(asked.map(text).filter((said) => /(remember|fake-note) /.test(said))).toEqual([])
  },
  120_000,
)

it.each(ENGINES)(
  '%s answers in its own chat with the whole conversation',
  async (last) => {
    const tag = `STAY${last.slice(0, 2)}`.toUpperCase()
    const { id } = await lostList(last === 'claude' ? 'codex' : 'claude', last, tag, 'directory')
    const { client, session } = await reopen(id, last, false)
    await say(client, 'go on', `go-${tag}`)
    await knows(client, last, session, `${tag}-ONE`)
    await knows(client, last, session, `${tag}-TWO`)
    await end(client)
  },
  120_000,
)
