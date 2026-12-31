// Another engine picked in a chat whose own engine does not run: the chat moves
// straight from its stored conversation, and that engine is never started.
import {
  chat,
  claudeSignedIn,
  connect,
  ENGINES,
  knows,
  MODEL,
  PAIRS,
  say,
  switchTo,
  teach,
  type Engine,
  type HostClient,
} from './session-three-engines.test-support'
import { endTestSessions } from '../../../test-support/end-sessions'
import { text } from '../../../test-support/session-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineDriver } from './engine-driver'

const core = () => import('./session-core')
const started: Engine[] = []
/** What the launch of an engine does instead of the real one. */
const launchOf: Partial<Record<Engine, EngineDriver['launch']>> = {}

beforeEach(async () => {
  claudeSignedIn.record({ loggedIn: true })
  const { engineDriver } = await import('./engine-drivers')
  for (const engine of ENGINES) {
    const driver = engineDriver(engine)
    const launch = driver.launch.bind(driver)
    vi.spyOn(driver, 'launch').mockImplementation((options) => {
      started.push(engine)
      return (launchOf[engine] ?? launch)(options)
    })
  }
})
afterEach(async () => {
  for (const engine of ENGINES) delete launchOf[engine]
  await endTestSessions()
  vi.restoreAllMocks()
})

/** A chat of `engine` that knows `words`; nothing of it runs. */
async function stored(engine: Engine, ...words: string[]): Promise<string> {
  const client = await chat(engine)
  for (const word of words) await teach(client, engine, word)
  return put(client)
}
/** The chat's session ends; its conversation id. */
async function put(client: HostClient): Promise<string> {
  const ids = client.frames.filter((f) => f.conversationId && /restarted|conversation-id/.test(f.type))
  await endTestSessions()
  client.close()
  started.length = 0
  return ids.at(-1)!.conversationId as string
}
async function open(conversationId: string, extra: Record<string, unknown> = {}): Promise<HostClient> {
  const client = await connect()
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
const asleep = (client: HostClient, from = 0) =>
  client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 20_000, from)
async function openAsleep(conversationId: string): Promise<HostClient> {
  const client = await open(conversationId)
  await asleep(client)
  return client
}
const pick = (client: HostClient, engine: Engine, extra: Record<string, unknown> = {}) =>
  client.send({ type: 'session:switch-engine', engine, model: MODEL[engine], ...extra })
const answered = (client: HostClient, from: number) =>
  client.next(
    (f) => (f.type === 'session:restarted' && !!f.engine) || f.type === 'session:engine-switch-failed',
    40_000,
    from,
  )
/** An engine has the message. */
const taken = (client: HostClient, id: string) =>
  client.next(
    (f) => f.type === 'session:submission' && f.id === id && ['read', 'fallback', 'uncertain'].includes(f.state),
    20_000,
  )
/** The engines the conversation went through. */
async function route(conversationId: string): Promise<string[]> {
  const { followCompactLinks } = await import('./compact-links')
  const { findOrRecreateSettingsDir } = await import('./session-resume-helpers')
  const { loadManifest } = await import('../conversation/manifest')
  const id = followCompactLinks(conversationId)
  const dir = await findOrRecreateSettingsDir(id, (await tokenId())!)
  return loadManifest(dir!)?.segments.map((segment) => segment.engine) ?? []
}
const tokenId = async () => (await (await import('../auth/tokens')).resolveToken('tok-a'))?.tokenId
/** Rows of the person, each once. */
const prompts = (client: HostClient) =>
  new Set(
    client
      .entries()
      .filter((e) => e.type === 'user')
      .map((e) => e.uuid),
  ).size

describe.each(PAIRS)('a sleeping %s chat', (from, to) => {
  it(`goes on with ${to} and never starts ${from}`, async () => {
    const id = await stored(from, 'harbour')
    const client = await openAsleep(id)
    const session = await switchTo(client, to)
    expect(started).toEqual([to])
    await knows(client, to, session, 'harbour')
    expect(await route(id)).toEqual([from, to])
  }, 90_000)
})

it.each(PAIRS)(
  'takes a %s chat to %s and back, asleep each time',
  async (first, second) => {
    let id = await stored(first, 'harbour')
    let client = await openAsleep(id)
    await switchTo(client, second)
    await teach(client, second, 'lantern')
    id = await put(client)
    client = await openAsleep(id)
    const session = await switchTo(client, first)
    expect([...new Set(started)]).toEqual([first]) // one that takes its own conversation back may reopen it
    await knows(client, first, session, 'lantern')
    expect(await route(id)).toEqual([first, second, first])
  },
  120_000,
)

it.each(ENGINES)(
  'leaves a %s chat whose engine hangs at its first start',
  async (from) => {
    const to = ENGINES.find((engine) => engine !== from)!
    const id = await stored(from, 'harbour')
    launchOf[from] = () => new Promise(() => {})
    const client = await open(id, { startAsleep: undefined, configPending: true, hookSyncFailed: false })
    client.send({ type: 'session:config-ready', hookSyncFailed: false, codexHookProtocol: 1 })
    await vi.waitFor(() => expect(started).toEqual([from]), 20_000)
    client.send({ type: 'session:submitText', data: 'which word', submissionId: 'held' })
    const t0 = Date.now()
    const session = await switchTo(client, to)
    expect(Date.now() - t0).toBeLessThan(15_000)
    await taken(client, 'held')
    expect(client.frames.filter((f) => f.id === 'held' && f.state === 'cancelled')).toEqual([])
    await knows(client, to, session, 'harbour')
    expect(started).toEqual([from, to])
    expect(await route(id)).toEqual([from, to])
  },
  90_000,
)

it.each(ENGINES)(
  'stops the wake of a %s chat; what waited for it goes to the next engine',
  async (from) => {
    const to = ENGINES.find((engine) => engine !== from)!
    const id = await stored(from, 'harbour')
    launchOf[from] = () => new Promise(() => {})
    const client = await openAsleep(id)
    client.send({ type: 'session:submitText', data: 'which word', submissionId: 'woke' })
    await vi.waitFor(() => expect(started).toEqual([from]), 20_000)
    const before = prompts(client)
    await switchTo(client, to)
    await taken(client, 'woke')
    await vi.waitFor(() => expect(prompts(client)).toBe(before + 1), 20_000)
    expect((await core()).getAllSessions()).toHaveLength(1)
  },
  90_000,
)

it.each(PAIRS)(
  'does not send to the next engine what %s took before the pick of %s',
  async (from, to) => {
    const id = await stored(from, 'harbour')
    const client = await openAsleep(id)
    await say(client, 'taken by the first', 'taken')
    await switchTo(client, to)
    await say(client, 'for the second', 'next')
    // The receipt of a message can come before its row.
    await vi.waitFor(() => expect(prompts(client)).toBe(3), 20_000)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const { getAllSessions } = await core()
    const [session] = getAllSessions()
    const { sessionConversationIds } = await import('./session-conversation-owner')
    expect(sessionConversationIds(session!)).not.toHaveLength(0)
    // The stored prompt, the one the first engine took, the one for the second: no copy of any.
    expect(prompts(client)).toBe(3)
    expect(client.frames.filter((f) => f.id === 'taken' && f.state === 'cancelled')).toEqual([])
  },
  90_000,
)

it.each(PAIRS)(
  'stays a sleeping %s chat when %s cannot start, and moves at the next pick',
  async (from, to) => {
    const id = await stored(from, 'harbour')
    const client = await openAsleep(id)
    launchOf[to] = () => Promise.reject(new Error('no such program'))
    const at = client.frames.length
    pick(client, to)
    client.send({ type: 'session:submitText', data: 'mine', submissionId: 'mine' })
    expect(await answered(client, at)).toMatchObject({
      type: 'session:engine-switch-failed',
      error: expect.stringContaining('no such program'),
    })
    // The person gets the words back: the engine left behind never sees them.
    await client.next((f) => f.id === 'mine' && f.state === 'cancelled' && f.text === 'mine', 10_000, at)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(started).toEqual([to])
    expect((await core()).getAllSessions()).toEqual([])
    expect(client.frames.slice(at).filter((f) => ['session:exit', 'session:error'].includes(f.type))).toEqual([])
    expect(await route(id)).toEqual([])

    delete launchOf[to]
    const session = await switchTo(client, to)
    await knows(client, to, session, 'harbour')
    expect(started).toEqual([to, to])
  },
  90_000,
)

it.each(ENGINES)(
  'keeps the history of a %s chat that runs and has not named itself yet',
  async (from) => {
    const to = ENGINES.find((engine) => engine !== from)!
    const id = await stored(from, 'harbour')
    const client = await open(id, { startAsleep: undefined })
    await client.next((f) => f.type === 'session:created')
    const [session] = (await core()).getAllSessions()
    session!.cliConversationId = null
    await knows(client, to, await switchTo(client, to), 'harbour')
  },
  90_000,
)

it('moves a chat once for a double click and for two clients', async () => {
  const id = await stored('antigravity', 'harbour')
  const [one, two] = [await openAsleep(id), await openAsleep(id)]
  const at = two.frames.length
  pick(one, 'claude')
  pick(one, 'claude')
  pick(two, 'claude')
  await answered(two, at)
  await vi.waitFor(async () => expect((await core()).getAllSessions()).toHaveLength(1), 20_000)
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(started).toEqual(['claude'])
  expect(await route(id)).toEqual(['antigravity', 'claude'])
  expect((await answered(two, at)).engine).toBe('claude')
}, 90_000)

it('answers a repeated pick with the chat as it is and moves nothing again', async () => {
  const id = await stored('antigravity', 'harbour')
  const client = await openAsleep(id)
  pick(client, 'claude', { requestId: 'pick-1' })
  await answered(client, 0)
  // The answer was lost with the socket; the client asks again.
  client.close()
  const again = await open(id, { startAsleep: undefined })
  await again.next((f) => f.type === 'session:created')
  const at = again.frames.length
  pick(again, 'claude', { requestId: 'pick-1' })
  expect(await answered(again, at)).toMatchObject({ type: 'session:restarted', engine: 'claude' })
  expect(started).toEqual(['claude'])
  expect(await route(id)).toEqual(['antigravity', 'claude'])
}, 90_000)

it('keeps a pick whose socket went away while the engine started', async () => {
  const id = await stored('antigravity', 'harbour')
  const client = await openAsleep(id)
  pick(client, 'claude', { requestId: 'pick-2' })
  await vi.waitFor(() => expect(started).toEqual(['claude']), 20_000)
  client.close()
  const again = await open(id, { startAsleep: undefined, engine: 'antigravity' })
  expect(await again.next((f) => f.type === 'session:created', 30_000)).toMatchObject({ engine: 'claude' })
  const at = again.frames.length
  pick(again, 'claude', { requestId: 'pick-2' })
  expect(await answered(again, at)).toMatchObject({ type: 'session:restarted', engine: 'claude' })
  await again.entry((e) => e.type === 'user')
  expect(started).toEqual(['claude'])
  expect(await route(id)).toEqual(['antigravity', 'claude'])
}, 90_000)

describe('an answer the engine did not finish', () => {
  const shownTurn = (client: HostClient, words: string) => {
    const answer = client.entries().filter((e) => e.type === 'assistant')
    const last = answer.at(-1)!
    const entry = { ...last, message: { ...last.message, content: [{ type: 'text', text: words }] } }
    return { turnId: 'turn-1', entries: [entry] }
  }
  const copies = (client: HostClient, words: string) =>
    new Set(
      client
        .entries()
        .filter((e) => e.type === 'assistant' && text(e).includes(words))
        .map((e) => e.uuid),
    ).size

  it.each(PAIRS)(
    'is not doubled when %s had recorded it, on the way to %s',
    async (from, to) => {
      const id = await stored(from, 'harbour')
      const client = await openAsleep(id)
      const answer = await client.entry((e) => e.type === 'assistant')
      const at = client.frames.length
      pick(client, to, { shownTurn: shownTurn(client, text(answer)) })
      expect(await answered(client, at)).toMatchObject({ type: 'session:restarted' })
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(copies(client, text(answer))).toBe(1)
    },
    90_000,
  )

  it.each(PAIRS)(
    'is kept when %s had not recorded it, on the way to %s',
    async (from, to) => {
      const id = await stored(from, 'harbour')
      const client = await openAsleep(id)
      const answer = await client.entry((e) => e.type === 'assistant')
      const words = `${text(answer)} and a lantern nobody wrote down`
      const at = client.frames.length
      pick(client, to, { shownTurn: shownTurn(client, words) })
      const moved = await answered(client, at)
      expect(moved).toMatchObject({ type: 'session:restarted' })
      await client.entry((e) => e.type === 'assistant' && text(e).includes('a lantern nobody wrote down'), 20_000)
      expect(copies(client, 'a lantern nobody wrote down')).toBe(1)
      await knows(client, to, moved.sessionId, 'a lantern nobody wrote down')
    },
    90_000,
  )
})
