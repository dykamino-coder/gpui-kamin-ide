// End-to-end: one chat switched between all three engines over the real Bridge
// session WebSocket, with the fakes in place of the CLIs (fake-claude.mjs under
// BRIDGE_DEV_FAKE_CLI, fake-codex.mjs behind the codex runtime, fake-antigravity.mjs
// under BRIDGE_ANTIGRAVITY_HOME). For each engine pair, there and back: what the
// chat said on one engine reaches the other one's own journal or context, and
// what was said there comes back. Only identity and DuckDB are stubbed.
import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

const state = vi.hoisted(() => {
  const nodeOs = require('node:os') as typeof import('node:os')
  const nodePath = require('node:path') as typeof import('node:path')
  const nodeFs = require('node:fs') as typeof import('node:fs')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'switch-e2e-'))
  const os = async (original: () => Promise<typeof import('node:os')>) => {
    const real = await original()
    return { ...real, default: { ...real, homedir: () => home }, homedir: () => home }
  }
  return { home, os }
})

vi.mock('os', state.os)
vi.mock('node:os', state.os)
vi.mock('../auth/tokens', () => ({
  resolveToken: async (token: string) => (token === 'tok-a' ? { userName: 'alice', tokenId: 'tid-a' } : null),
}))
vi.mock('../stats/database/lifecycle', () => ({
  getDataDir: () => require('node:path').join(state.home, 'data'),
  getDb: async () => ({ run: async () => {}, runAndReadAll: async () => ({ getRowObjects: () => [] }) }),
}))
vi.mock('../stats/database/write-lock', () => ({ withStatsWrite: async (fn: () => Promise<unknown>) => fn() }))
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
let engineAuth: typeof import('../engine/engine-auth')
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
  const configMod = await import('../config')
  runtimeMod = await import('../codex/codex-runtime')
  runtimeMod.setCodexRuntimeForTests(
    new runtimeMod.CodexRuntime({
      home: path.join(state.home, 'codex-home'),
      command: { command: process.execPath, args: [FAKE_CODEX] },
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
      extraEnv: { FAKE_CODEX_LOGGED_IN: '1', FAKE_CODEX_LOGIN_DELAY_MS: '50' },
    }),
  )
  engineAuth = await import('../engine/engine-auth')
  const claude = new engineAuth.ClaudeAuthMonitor({ probe: async () => ({ loggedIn: true }), onChange: () => {} })
  claude.record({ loggedIn: true })
  engineAuth.setClaudeAuthForTests(claude)
  claudeSignedIn = claude
  const { Hono } = await import('hono')
  const { serve } = await import('@hono/node-server')
  const { handleMcpRequest, handleMcpGet, handleMcpDelete } = await import('./mcp-http-handler')
  const app = new Hono()
  app.post('/mcp/:sessionId', handleMcpRequest)
  app.get('/mcp/:sessionId', handleMcpGet)
  app.delete('/mcp/:sessionId', handleMcpDelete)
  app.route('/', (await import('../hooks/routes')).createHooksRoutes())
  app.route('/', (await import('../sync/routes')).createSyncRoutes())
  server = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s as never))
  })
  port = (server.address() as AddressInfo).port
  configMod.config.port = port
  ;(await import('./session-ws')).attachSessionWebSocket(server as never)
  ;(await import('../server/ws')).installUpgradeHandler(server as never)
}, 30_000)

afterAll(async () => {
  await (await import('./session-core')).shutdownAll()
  await runtimeMod.shutdownCodexRuntime()
  await new Promise((r) => server.close(r))
  vi.unstubAllEnvs()
  try {
    fs.rmSync(state.home, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 })
  } catch (err) {
    if (process.platform !== 'win32') throw err
  }
}, 30_000)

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
    const { default: Database } = await import('better-sqlite3')
    // The conversation agy has open: the one its --conversation named (the fake
    // records its launch flags in the session directory).
    const steps = () => {
      const dir = getSession(sessionId)?.settingsDir
      const launched = dir && path.join(dir, 'fake-args.json')
      if (!launched || !fs.existsSync(launched)) return ''
      const args = JSON.parse(fs.readFileSync(launched, 'utf8')) as string[]
      const file = antigravityDatabase(args[args.indexOf('--conversation') + 1] ?? '')
      if (!args.includes('--conversation') || !file || !fs.existsSync(file)) return ''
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
  const restarted = await client.next(
    (f) => f.type === 'session:restarted' || f.type === 'session:engine-switch-failed',
    from,
    30_000,
  )
  expect(restarted, JSON.stringify(restarted)).toMatchObject({ type: 'session:restarted', engine })
  return restarted.sessionId // the joining engine's session behind the same chat
}

// All six ordered pairs: each engine leads once with each other one.
const ENGINES = Object.keys(MODEL) as Engine[]
const PAIRS = ENGINES.flatMap((a) => ENGINES.filter((b) => b !== a).map((b) => [a, b] as [Engine, Engine]))

describe('engine switch there and back keeps the history, for every pair of engines', () => {
  it.each(PAIRS)(
    '%s → %s → back',
    async (first, second) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/session`)
      await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
      const client = new Client(ws)
      try {
        client.send({ type: 'session:create', token: 'tok-a', protocolVersion: 1, engine: first, cwd: '/work/project' })
        const created = await client.next((f) => f.type === 'session:created' || f.type === 'session:error')
        expect(created).toMatchObject({ type: 'session:created', engine: first })
        const tag = `${first.slice(0, 2)}${second.slice(0, 2)}`.toUpperCase()
        await teach(client, first, `${tag}-ONE`)
        let session = await switchTo(client, second)
        await knows(client, second, session, `${tag}-ONE`)
        await teach(client, second, `${tag}-TWO`)
        session = await switchTo(client, first)
        await knows(client, first, session, `${tag}-TWO`)
        await knows(client, first, session, `${tag}-ONE`)
      } finally {
        client.send({ type: 'session:end' })
        ws.close()
      }
    },
    120_000,
  )
})

// A switch that does not commit always answers: KaminIDE keeps the chat's
// engine request pending until it hears, and a silent end left it waiting.
describe('every engine switch gets an answer', () => {
  async function chat(engine: Engine): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/session`)
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
    const client = new Client(ws)
    client.send({ type: 'session:create', token: 'tok-a', protocolVersion: 1, engine, cwd: '/work/project' })
    expect(await client.next((f) => f.type === 'session:created' || f.type === 'session:error')).toMatchObject({
      engine,
    })
    return client
  }
  const answer = (client: Client, from: number) =>
    client.next((f) => f.type === 'session:restarted' || f.type === 'session:engine-switch-failed', from, 10_000)

  it('when the sign-in check of the joining engine breaks', async () => {
    const client = await chat('codex')
    engineAuth.setClaudeAuthForTests({
      loggedInWithin: async () => {
        throw new Error('sign-in probe broke')
      },
    } as never)
    try {
      const from = client.frames.length
      client.send({ type: 'session:switch-engine', engine: 'claude', model: MODEL.claude })
      expect(await answer(client, from)).toMatchObject({
        type: 'session:engine-switch-failed',
        error: expect.stringContaining('sign-in probe broke'),
      })
    } finally {
      engineAuth.setClaudeAuthForTests(claudeSignedIn)
      client.send({ type: 'session:end' })
      client.ws.close()
    }
  }, 60_000)

  it('when the chat ends while the switch runs', async () => {
    const client = await chat('claude')
    try {
      const from = client.frames.length
      client.send({ type: 'session:switch-engine', engine: 'codex', model: MODEL.codex })
      client.send({ type: 'session:end' })
      expect(await answer(client, from)).toMatchObject({ type: 'session:engine-switch-failed' })
    } finally {
      client.ws.close()
    }
  }, 60_000)
})
