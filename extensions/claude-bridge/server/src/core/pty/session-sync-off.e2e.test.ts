// End-to-end: what an engine needs to start never depends on the owner's choice
// to upload a home folder. With synchronisation turned off (DELETE
// /api/sync/:tokenId, the client's "off"), or with any one category left out of
// the uploads, a protocol-v1 chat starts, resumes and switches to each of the
// three engines from the server's defaults; turning synchronisation on or off
// while a chat runs changes nothing about that. Fakes stand in for the CLIs.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { listen, shutdown, state } from './session-test-server.test-support'
import { Client, type Frame } from '../../../test-support/session-client'
import { stopRecordedRelays } from '../../../test-support/fake-relays'

vi.mock('../engine/engine-enablement', async (original) => ({
  ...(await original<typeof import('../engine/engine-enablement')>()),
  engineEnabled: () => true,
}))

type Engine = 'claude' | 'codex' | 'antigravity'
const ENGINES: Engine[] = ['claude', 'codex', 'antigravity']
const MODEL: Record<Engine, string> = {
  claude: 'claude-sonnet-5-5',
  codex: 'gpt-fake',
  antigravity: 'fake-google-model',
}
const FAKE_CODEX = fileURLToPath(new URL('../../../test-support/fake-codex.mjs', import.meta.url))
const HASH = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
const V1 = { protocolVersion: 1, codexHookProtocol: 1, hookSyncFailed: false }

let port = 0
let server: import('node:http').Server
let runtime: typeof import('../codex/codex-runtime')

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', state.home)
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(state.home, 'antigravity-home'))
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(state.home, 'sync'))
  const token = path.join(state.home, 'antigravity-home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(token), { recursive: true })
  fs.writeFileSync(token, 'fake-token')
  runtime = await import('../codex/codex-runtime')
  runtime.setCodexRuntimeForTests(
    new runtime.CodexRuntime({
      home: path.join(state.home, 'codex-home'),
      command: { command: process.execPath, args: [FAKE_CODEX] },
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
      extraEnv: { FAKE_CODEX_LOGGED_IN: '1', FAKE_CODEX_LOGIN_DELAY_MS: '50' },
    }),
  )
  const auth = await import('../engine/engine-auth')
  const claude = new auth.ClaudeAuthMonitor({ probe: async () => ({ loggedIn: true }), onChange: () => {} })
  claude.record({ loggedIn: true })
  auth.setClaudeAuthForTests(claude)
  ;({ server, port } = await listen(async (app) => {
    app.route('/', (await import('../sync/snapshot-removal')).createSyncApi())
  }))
}, 30_000)

afterEach(async () => {
  await (await import('../../../test-support/end-sessions')).endTestSessions()
  await stopRecordedRelays(state.home)
  await Client.closeAll()
}, 30_000)

afterAll(async () => {
  await shutdown(server, () => runtime.shutdownCodexRuntime())
  vi.unstubAllEnvs()
}, 30_000)

const api = (suffix: string, init: RequestInit) =>
  fetch(`http://127.0.0.1:${port}/api/sync/${HASH}${suffix}`, {
    ...init,
    headers: { authorization: 'Bearer tok-a', 'content-type': 'application/json' },
  })

/** The client's "off": nothing is uploaded and the server keeps no copy. */
async function turnSyncOff(): Promise<void> {
  const response = await api('', { method: 'DELETE' })
  expect(response.status).toBe(200)
}

/** The client's uploads with every category, less the ones turned off (the
 *  shapes home-sync.ts sends: a map empty, a file absent, plugins empty). */
async function upload(cwd: string, off: string[] = []): Promise<void> {
  const all: Record<string, Record<string, unknown>> = {
    agents: { agents: { 'helper.md': '---\nname: helper\ndescription: helper\n---\nhelp' } },
    skills: { skills: { 'check/SKILL.md': '---\nname: check\ndescription: check\n---\ncheck' } },
    commands: { commands: { 'go.md': 'go' } },
    rules: { rules: { 'style.md': 'style' } },
    instructions: { claudeMd: '# mine' },
    settings: { settings: JSON.stringify({ env: { SYNCED: '1' } }) },
    plugins: { plugins: {}, toolHookPlugins: [] },
  }
  const body: Record<string, unknown> = {}
  for (const [category, fields] of Object.entries(all))
    Object.assign(
      body,
      off.includes(category)
        ? Object.fromEntries(
            Object.entries(fields).map(([key, value]) => [
              key,
              typeof value === 'string' ? undefined : Array.isArray(value) ? [] : {},
            ]),
          )
        : fields,
    )
  for (const [kind, extra] of [
    ['user', {}],
    ['project', { projectPath: cwd }],
  ] as const) {
    const response = await api(`/${kind}`, { method: 'POST', body: JSON.stringify({ ...body, ...extra }) })
    expect(response.status, await response.clone().text()).toBe(200)
  }
}

async function start(engine: Engine, cwd: string): Promise<{ client: Client; sessionId: string }> {
  const client = await Client.open(port)
  client.send({ type: 'session:create', token: 'tok-a', ...V1, engine, model: MODEL[engine], cwd })
  const created = await client.next((f) => f.type === 'session:created' || f.type === 'session:error', 30_000)
  expect(created, JSON.stringify(created)).toMatchObject({ type: 'session:created', engine })
  return { client, sessionId: created.sessionId }
}

/** A turn the engine answers: it runs, not only launches. */
async function answers(client: Client, engine: Engine, word: string): Promise<void> {
  const typed = engine === 'claude' ? `/fake-note ${word}` : `remember ${word}`
  const from = client.frames.length
  client.send({ type: 'session:submitText', data: typed, submissionId: `say-${word}` })
  await client.next(
    (f) =>
      f.type === 'jsonl:entries' &&
      (f.entries as Frame[]).some((e) => e.type === 'assistant' && JSON.stringify(e.message).includes(word)),
    30_000,
    from,
  )
}

async function switchTo(client: Client, engine: Engine): Promise<void> {
  const from = client.frames.length
  client.send({ type: 'session:switch-engine', engine, model: MODEL[engine] })
  const answer = await client.next(
    (f) => f.type === 'session:restarted' || f.type === 'session:engine-switch-failed',
    30_000,
    from,
  )
  expect(answer, JSON.stringify(answer)).toMatchObject({ type: 'session:restarted', engine })
}

/** A guard which denies every tool of a Codex chat when its snapshot is missing. */
async function codexGuarded(sessionId: string): Promise<boolean> {
  const { listSession } = await import('../hooks/registry')
  return JSON.stringify(listSession(sessionId)).includes('Missing snapshot')
}

describe('sync turned off', () => {
  it.each(ENGINES)(
    '%s starts, answers and resumes from the server defaults',
    async (engine) => {
      await turnSyncOff()
      const cwd = `/work/off-${engine}`
      const { client, sessionId } = await start(engine, cwd)
      await answers(client, engine, `OFF${engine.toUpperCase()}`)
      if (engine === 'codex') expect(await codexGuarded(sessionId)).toBe(false)
      const conversationId = client.frames.find((f) => f.type === 'session:conversation-id')?.conversationId
      expect(conversationId).toBeTruthy()
      // Wake: the chat's CLI is gone and the next message launches it again.
      await client.end(sessionId)
      const resumed = await Client.open(port)
      resumed.send({ type: 'session:resume', token: 'tok-a', ...V1, conversationId, cwd, engine })
      const created = await resumed.next((f) => f.type === 'session:created' || f.type === 'session:error', 30_000)
      expect(created, JSON.stringify(created)).toMatchObject({ type: 'session:created', engine })
    },
    120_000,
  )

  it('a chat switches to each engine and back', async () => {
    await turnSyncOff()
    const { client } = await start('claude', '/work/off-switch')
    for (const engine of ['codex', 'antigravity', 'claude', 'antigravity', 'codex'] as Engine[])
      await switchTo(client, engine)
  }, 180_000)
})

describe('one category left out of the uploads', () => {
  const CATEGORIES = ['agents', 'skills', 'commands', 'rules', 'instructions', 'settings', 'plugins']
  it.each(CATEGORIES)(
    'without %s, every engine starts',
    async (category) => {
      const cwd = `/work/without-${category}`
      await upload(cwd, [category])
      for (const engine of ENGINES) {
        const { client, sessionId } = await start(engine, cwd)
        if (engine === 'codex') expect(await codexGuarded(sessionId)).toBe(false)
        await client.end(sessionId)
      }
    },
    120_000,
  )
})

describe('sync turned on or off while a chat runs', () => {
  it('off mid-chat: switching to Antigravity and Codex still starts them', async () => {
    const cwd = '/work/off-mid-chat'
    await upload(cwd)
    const { client } = await start('antigravity', cwd)
    await turnSyncOff()
    await switchTo(client, 'codex')
    await switchTo(client, 'antigravity')
  }, 120_000)

  it('on again mid-chat: the new snapshot is used and a stale "off" is not', async () => {
    const cwd = '/work/on-mid-chat'
    await turnSyncOff()
    const { client } = await start('antigravity', cwd)
    await upload(cwd)
    const { syncTurnedOff } = await import('../sync/storage')
    expect(syncTurnedOff(HASH)).toBe(false)
    await switchTo(client, 'codex')
    await switchTo(client, 'antigravity')
  }, 120_000)

  it.each(['claude', 'codex', 'antigravity'])(
    'refuses a failed upload before launching %s',
    async (engine) => {
      const client = await Client.open(port)
      client.send({
        type: 'session:create',
        token: 'tok-a',
        ...V1,
        hookSyncFailed: true,
        engine,
        cwd: '/work/failed',
      })
      const created = await client.next((f) => f.type === 'session:created' || f.type === 'session:error', 30_000)
      expect(JSON.stringify(created)).toContain('synchronization failed')
    },
    60_000,
  )
})
