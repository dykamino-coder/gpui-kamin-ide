// One chat on all three engines over the real Bridge session WebSocket, with the
// fakes in place of the CLIs (fake-claude.mjs under BRIDGE_DEV_FAKE_CLI,
// fake-codex.mjs behind the codex runtime, fake-antigravity.mjs under
// BRIDGE_ANTIGRAVITY_HOME), and what each engine itself knows of the chat.
import { listen, shutdown, state } from './session-test-server.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, vi } from 'vitest'
import { Client, type Frame, text } from '../../../test-support/session-client'

// The administrator enabled Antigravity (it is off by default); a test may switch engines off.
const { switchedOff } = vi.hoisted(() => ({ switchedOff: new Set<string>() }))
vi.mock('../engine/engine-enablement', async (original) => ({
  ...(await original<typeof import('../engine/engine-enablement')>()),
  engineEnabled: (engine: string) => !switchedOff.has(engine),
}))

const FAKE_CODEX = fileURLToPath(new URL('../../../test-support/fake-codex.mjs', import.meta.url))
type Engine = 'claude' | 'codex' | 'antigravity'
type Entry = ReturnType<Client['entries']>[number]
const MODEL: Record<Engine, string> = {
  claude: 'claude-sonnet-5-5',
  codex: 'gpt-fake',
  antigravity: 'fake-google-model',
}

/** The KaminIDE host: every hook succeeds, every MCP tool answers. */
class HostClient extends Client {
  static override async open(port: number): Promise<HostClient> {
    return new HostClient(await this.connect(port), 20_000)
  }

  protected override respond(frame: Frame): void {
    if (frame.type !== 'hook:execute') return super.respond(frame)
    const result = { exitCode: 0, outcome: 'success', stdout: '{}', stderr: '', durationMs: 1 }
    this.send({ type: 'hook:response', requestId: frame.requestId, result })
  }

  /** A chat entry that came after frame `from`: a switch replays the earlier ones. */
  added(pred: (e: Entry) => boolean, from: number): Promise<Entry> {
    const shown = (frames: Frame[]) => frames.filter((f) => f.type === 'jsonl:entries').flatMap((f) => f.entries)
    const old = new Set(shown(this.frames.slice(0, from)).map((e) => e.uuid))
    return vi.waitFor(
      () => {
        const hit = shown(this.frames.slice(from)).find((e) => !old.has(e.uuid) && pred(e))
        if (!hit) throw new Error(`no such entry after frame ${from}`)
        return hit
      },
      { timeout: 20_000, interval: 25 },
    )
  }
}

let port = 0
let server: import('node:http').Server
let runtimeMod: typeof import('../codex/codex-runtime')
let claudeSignedIn: import('../engine/engine-auth').ClaudeAuthMonitor

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', state.home)
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(state.home, 'antigravity-home'))
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(state.home, 'sync'))
  // Signed in to all three (invented token content).
  const token = path.join(state.home, 'antigravity-home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(token), { recursive: true })
  fs.writeFileSync(token, 'fake-token')
  runtimeMod = await import('../codex/codex-runtime')
  runtimeMod.setCodexRuntimeForTests(
    new runtimeMod.CodexRuntime({
      home: path.join(state.home, 'codex-home'),
      command: { command: process.execPath, args: [FAKE_CODEX] },
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
      extraEnv: { FAKE_CODEX_LOGGED_IN: '1', FAKE_CODEX_LOGIN_DELAY_MS: '50' },
    }),
  )
  const engineAuth = await import('../engine/engine-auth')
  claudeSignedIn = new engineAuth.ClaudeAuthMonitor({ probe: async () => ({ loggedIn: true }), onChange: () => {} })
  claudeSignedIn.record({ loggedIn: true })
  engineAuth.setClaudeAuthForTests(claudeSignedIn)
  ;({ server, port } = await listen(async (app) => {
    app.route('/', (await import('../sync/routes')).createSyncRoutes())
  }))
}, 30_000)

afterAll(async () => {
  await shutdown(server, () => runtimeMod.shutdownCodexRuntime())
  vi.unstubAllEnvs()
}, 30_000)

const connect = () => HostClient.open(port)

/** A new chat on `engine`. */
async function chat(engine: Engine, cwd = '/work/project'): Promise<HostClient> {
  const client = await connect()
  client.send({ type: 'session:create', token: 'tok-a', protocolVersion: 1, engine, cwd })
  expect(await client.next((f) => f.type === 'session:created' || f.type === 'session:error')).toMatchObject({
    type: 'session:created',
    engine,
  })
  return client
}

async function say(client: HostClient, message: string, id: string): Promise<number> {
  const from = client.frames.length
  client.send({ type: 'session:submitText', data: message, submissionId: id })
  const settled = ['read', 'fallback', 'uncertain']
  await client.next((f) => f.type === 'session:submission' && f.id === id && settled.includes(f.state), 20_000, from)
  return from
}

/** The engine's turn that puts `word` into the conversation, and its answer. */
const TEACH: Record<Engine, (word: string) => { typed: string; answer: string }> = {
  claude: (word) => ({ typed: `/fake-note ${word}`, answer: `noted: ${word}` }),
  codex: (word) => ({ typed: `remember ${word}`, answer: `echo: remember ${word}` }),
  antigravity: (word) => ({ typed: `remember ${word}`, answer: `Fake response: remember ${word}` }),
}
async function teach(client: HostClient, engine: Engine, word: string): Promise<void> {
  const { typed, answer } = TEACH[engine](word)
  const from = await say(client, typed, `teach-${word}`)
  await client.added((e) => e.type === 'assistant' && text(e).startsWith(answer), from)
}

/** What the engine itself has of the conversation: Claude's and ChatGPT's
 *  context (their fakes answer from it), Antigravity's native database. */
const KNOWS: Record<Engine, (client: HostClient, sessionId: string, word: string) => Promise<void>> = {
  claude: recalls,
  codex: recalls,
  antigravity: hasStep,
}
const knows = (client: HostClient, engine: Engine, sessionId: string, word: string) =>
  KNOWS[engine](client, sessionId, word)

async function recalls(client: HostClient, _sessionId: string, word: string): Promise<void> {
  const from = await say(client, `/fake-recall ${word}`, `recall-${word}-${client.frames.length}`)
  const recall = await client.added((e) => e.type === 'assistant' && text(e).startsWith('recall:'), from)
  expect(text(recall)).toContain(word)
}

async function hasStep(_client: HostClient, sessionId: string, word: string): Promise<void> {
  const { getSession } = await import('./session-core')
  const { antigravityDatabase } = await import('./antigravity-database')
  const { engineDriver } = await import('./engine-drivers')
  const { default: Database } = await import('better-sqlite3')
  // The conversation agy has open: the one its --conversation named (the fake
  // records its launch flags in the session directory), else the one it began.
  const steps = () => {
    const session = getSession(sessionId)
    const launched = session && path.join(session.settingsDir, 'fake-args.json')
    if (!launched || !fs.existsSync(launched)) return ''
    const args = JSON.parse(fs.readFileSync(launched, 'utf8')) as string[]
    const resumed = args.includes('--conversation') && args[args.indexOf('--conversation') + 1]
    const file = antigravityDatabase(resumed || engineDriver('antigravity').openedNativeId?.(session) || '')
    if (!file || !fs.existsSync(file)) return ''
    const db = new Database(file, { readonly: true })
    try {
      const rows = db.prepare('SELECT step_payload AS p FROM steps').all() as { p: Buffer }[]
      return rows.map((row) => Buffer.from(row.p).toString('latin1')).join('\n')
    } finally {
      db.close()
    }
  }
  await expect.poll(steps, { timeout: 20_000 }).toContain(word)
}

async function switchTo(client: HostClient, engine: Engine): Promise<string> {
  const from = client.frames.length
  client.send({ type: 'session:switch-engine', engine, model: MODEL[engine] })
  // A sleeping chat wakes first, on the engine it was on.
  const restarted = await client.next(
    (f) => (f.type === 'session:restarted' && !!f.engineSwitch) || f.type === 'session:engine-switch-failed',
    30_000,
    from,
  )
  expect(restarted, JSON.stringify(restarted)).toMatchObject({ type: 'session:restarted', engine })
  expect(restarted.engineNotice).toBeUndefined()
  return restarted.sessionId // the joining engine's session behind the same chat
}

// All six ordered pairs: each engine leads once with each other one.
const ENGINES = Object.keys(MODEL) as Engine[]
const PAIRS = ENGINES.flatMap((a) => ENGINES.filter((b) => b !== a).map((b) => [a, b] as [Engine, Engine]))

export {
  claudeSignedIn,
  chat,
  connect,
  ENGINES,
  knows,
  MODEL,
  PAIRS,
  port,
  say,
  switchedOff,
  switchTo,
  teach,
  type HostClient,
  type Engine,
}
