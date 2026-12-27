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

/** The pictures in Claude's own transcript. Its API takes them from the user
 *  only, and never as a `data:` address. */
async function picturesOfClaude(sessionId: string): Promise<{ user: number; refused: number }> {
  const { getSession } = await import('./session-core')
  const { activeSegment, readManifest } = await import('../conversation/manifest')
  const { nativeTranscriptPath } = await import('../conversation/native-paths')
  const own = nativeTranscriptPath(activeSegment(readManifest(getSession(sessionId)!.conversation!.dir)!))!
  const rows = fs.readFileSync(own, 'utf8').trim().split('\n')
  const pictures = rows.filter((row) => row.includes('"type":"image"'))
  const taken = pictures.filter((row) => JSON.parse(row).type === 'user' && !row.includes('"url":"data:'))
  return { user: taken.length, refused: pictures.length - taken.length }
}

it.each(PAIRS)(
  '%s joins before the first message to a chat that was on %s',
  async (next, last) => {
    const tag = `LOST${next.slice(0, 2)}${last.slice(0, 2)}`.toUpperCase()
    const { id, log } = await lostList(next, last, tag, 'file')
    // Earlier ChatGPT rows keep a picture so, and the repair of a Claude transcript would rewrite them.
    const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
    // Every row of the log names the row before it. One without a parent would be a rewind to the start.
    const newest = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').at(-1)!) as { uuid: string }
    const picture = (role: 'user' | 'assistant') => ({
      type: role,
      uuid: `${role}-picture-${tag}`,
      parentUuid: role === 'user' ? newest.uuid : `user-picture-${tag}`,
      engine: 'codex',
      message: { role, content: [{ type: 'image', source: { type: 'url', url } }] },
    })
    fs.appendFileSync(log, `${JSON.stringify(picture('user'))}\n${JSON.stringify(picture('assistant'))}\n`)
    const before = fs.readFileSync(log, 'utf8')
    const { client } = await reopen(id, last, true)
    const session = await switchTo(client, next)
    await knows(client, next, session, `${tag}-ONE`)
    await knows(client, next, session, `${tag}-TWO`)
    if (next === 'claude') expect(await picturesOfClaude(session)).toEqual({ user: 2, refused: 0 })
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
