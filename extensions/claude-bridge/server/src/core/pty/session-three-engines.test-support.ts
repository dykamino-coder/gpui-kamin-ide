// One chat on all three engines over the real Bridge session WebSocket, with the
// fakes in place of the CLIs (fake-claude.mjs under BRIDGE_DEV_FAKE_CLI,
// fake-codex.mjs behind the codex runtime, fake-antigravity.mjs under
// BRIDGE_ANTIGRAVITY_HOME), and what each engine itself knows of the chat.
import { listen, shutdown, state } from './session-test-server.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, vi } from 'vitest'
import WebSocket from 'ws'

// The administrator enabled Antigravity (it is off by default).
vi.mock('../engine/engine-enablement', async (original) => ({
  ...(await original<typeof import('../engine/engine-enablement')>()),
  engineEnabled: () => true,
}))

const FAKE_CODEX = fileURLToPath(new URL('../../../test-support/fake-codex.mjs', import.meta.url))
type Engine = 'claude' | 'codex' | 'antigravity'
type Frame = Record<string, any> & { type: string }
const MODEL: Record<Engine, string> = {
  claude: 'claude-sonnet-5-5',
  codex: 'gpt-fake',
  antigravity: 'fake-google-model',
}

async function until<T>(find: () => T | undefined, what: string, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const hit = find()
    if (hit !== undefined) return hit
    if (Date.now() > deadline) throw new Error(`not seen: ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}
const shown = (frames: Frame[]): Record<string, any>[] =>
  frames.filter((f) => f.type === 'jsonl:entries').flatMap((f) => f.entries as Record<string, any>[])

class Client {
  readonly frames: Frame[] = []

  constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as Frame
      this.frames.push(frame)
      // The KaminIDE host: every hook succeeds, every MCP tool answers.
      const result =
        frame.type === 'hook:execute'
          ? { exitCode: 0, outcome: 'success', stdout: '{}', stderr: '', durationMs: 1 }
          : { content: [{ type: 'text', text: 'ok' }] }
      if (frame.type === 'hook:execute' || frame.type === 'mcp:call')
        this.send({ type: frame.type.replace(/:.*/, ':response'), requestId: frame.requestId, result })
    })
  }

  send(msg: Frame): void {
    this.ws.send(JSON.stringify(msg))
  }

  next(pred: (f: Frame) => boolean, from = 0, timeoutMs = 20_000): Promise<Frame> {
    return until(() => this.frames.slice(from).find(pred), `a frame after ${from}`, timeoutMs)
  }

  /** A new chat entry after frame `from`: a switch replays the earlier ones. */
  entry(pred: (e: Record<string, any>) => boolean, from: number): Promise<Record<string, any>> {
    const old = new Set(shown(this.frames.slice(0, from)).map((e) => e.uuid))
    return until(() => shown(this.frames.slice(from)).find((e) => !old.has(e.uuid) && pred(e)), `entry after ${from}`)
  }
}

const text = (e: Record<string, any>): string =>
  typeof e.message?.content === 'string'
    ? e.message.content
    : (e.message?.content ?? []).map((b: any) => b.text ?? '').join('')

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

async function connect(): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/session`)
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
  return new Client(ws)
}

/** A new chat on `engine`. */
async function chat(engine: Engine): Promise<Client> {
  const client = await connect()
  client.send({ type: 'session:create', token: 'tok-a', protocolVersion: 1, engine, cwd: '/work/project' })
  expect(await client.next((f) => f.type === 'session:created' || f.type === 'session:error')).toMatchObject({
    type: 'session:created',
    engine,
  })
  return client
}

async function say(client: Client, message: string, id: string): Promise<number> {
  const from = client.frames.length
  client.send({ type: 'session:submitText', data: message, submissionId: id })
  const settled = ['read', 'fallback', 'uncertain']
  await client.next((f) => f.type === 'session:submission' && f.id === id && settled.includes(f.state), from)
  return from
}

/** The engine's turn that puts `word` into the conversation, and its answer. */
async function teach(client: Client, engine: Engine, word: string): Promise<void> {
  const typed = engine === 'claude' ? `/fake-note ${word}` : `remember ${word}`
  const answer =
    engine === 'claude' ? `noted: ${word}` : engine === 'codex' ? `echo: ${typed}` : `Fake response: ${typed}`
  const from = await say(client, typed, `teach-${word}`)
  await client.entry((e) => e.type === 'assistant' && text(e).startsWith(answer), from)
}

/** What the engine itself has of the conversation: Claude's and ChatGPT's
 *  context (their fakes answer from it), Antigravity's native database. */
async function knows(client: Client, engine: Engine, sessionId: string, word: string): Promise<void> {
  if (engine === 'antigravity') {
    const { getSession } = await import('./session-core')
    const { antigravityDatabase } = await import('./antigravity-journal')
    const { engineDriver } = await import('./engine-drivers')
    const { default: Database } = await import('better-sqlite3')
    // The conversation agy has open: the one its --conversation named (the fake
    // records its launch flags in the session directory).
    // A session that started a new conversation names it itself.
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
    return
  }
  const from = await say(client, `/fake-recall ${word}`, `recall-${word}-${client.frames.length}`)
  const recall = await client.entry((e) => e.type === 'assistant' && text(e).startsWith('recall:'), from)
  expect(text(recall), `${engine} knows ${word}`).toContain(word)
}

async function switchTo(client: Client, engine: Engine): Promise<string> {
  const from = client.frames.length
  client.send({ type: 'session:switch-engine', engine, model: MODEL[engine] })
  // A sleeping chat wakes first, on the engine it was on.
  const restarted = await client.next(
    (f) => (f.type === 'session:restarted' && !!f.engineSwitch) || f.type === 'session:engine-switch-failed',
    from,
    30_000,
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
  say,
  switchTo,
  teach,
  text,
  type Client,
  type Engine,
}
