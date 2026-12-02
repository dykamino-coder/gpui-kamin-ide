// End-to-end: an Antigravity chat through the real Bridge session WebSocket,
// the real MCP HTTP gateway and hook route, with test-support/fake-antigravity.mjs
// in place of agy. Only identity (token lookup) and DuckDB are stubbed; HOME is
// a temp dir. The scenario a user runs: create a chat, pick plan before the
// first message, send a task.
import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

const state = vi.hoisted(() => {
  const nodeOs = require('node:os') as typeof import('node:os')
  const nodePath = require('node:path') as typeof import('node:path')
  const nodeFs = require('node:fs') as typeof import('node:fs')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'agy-e2e-'))
  return { home }
})

vi.mock('os', async (original) => {
  const real = await original<typeof import('os')>()
  return { ...real, default: { ...real, homedir: () => state.home }, homedir: () => state.home }
})
vi.mock('node:os', async (original) => {
  const real = await original<typeof import('node:os')>()
  return { ...real, default: { ...real, homedir: () => state.home }, homedir: () => state.home }
})
vi.mock('../auth/tokens', () => ({
  resolveToken: async (token: string) => (token === 'tok-a' ? { userName: 'alice', tokenId: 'tid-a' } : null),
}))
vi.mock('../stats/database/lifecycle', () => ({
  getDataDir: () => require('node:path').join(state.home, 'data'),
  getDb: async () => ({
    run: async () => {},
    runAndReadAll: async () => ({ getRowObjects: () => [] }),
  }),
}))
// The administrator enabled Antigravity (it is off by default).
vi.mock('../engine/engine-enablement', async (original) => ({
  ...(await original<typeof import('../engine/engine-enablement')>()),
  engineEnabled: () => true,
}))
vi.mock('../stats/database/write-lock', () => ({ withStatsWrite: async (fn: () => Promise<unknown>) => fn() }))

type Frame = Record<string, any> & { type: string }

class Client {
  readonly frames: Frame[] = []
  private waiters: Array<{ pred: (f: Frame) => boolean; resolve: (f: Frame) => void }> = []
  readonly mcpCalls: Frame[] = []

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as Frame
      this.frames.push(frame)
      if (frame.type === 'mcp:call') {
        this.mcpCalls.push(frame)
        this.send({
          type: 'mcp:response',
          requestId: frame.requestId,
          ...(frame.taskOwner ? { taskOwner: frame.taskOwner, sessionId: frame.sessionId } : {}),
          result: { content: [{ type: 'text', text: `host ran ${frame.toolName}` }] },
        })
      }
      for (const w of [...this.waiters]) {
        if (w.pred(frame)) {
          this.waiters.splice(this.waiters.indexOf(w), 1)
          w.resolve(frame)
        }
      }
    })
  }

  static async open(port: number): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/session`)
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
    return new Client(ws)
  }

  send(msg: Frame): void {
    this.ws.send(JSON.stringify(msg))
  }

  next(pred: (f: Frame) => boolean, timeoutMs = 20_000, from = 0): Promise<Frame> {
    const seen = this.frames.slice(from).find(pred)
    if (seen) return Promise.resolve(seen)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timeout waiting for frame; got ${this.frames.map((f) => f.type).join(',')}`)),
        timeoutMs,
      )
      this.waiters.push({ pred, resolve: (f) => (clearTimeout(timer), resolve(f)) })
    })
  }

  close(): void {
    this.ws.close()
  }
}

let port = 0
let server: import('node:http').Server

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', state.home)
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(state.home, 'antigravity-home'))
  // The shared account is signed in (invented token content).
  const token = path.join(state.home, 'antigravity-home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(token), { recursive: true })
  fs.writeFileSync(token, 'fake-token')
  const configMod = await import('../config')
  const { Hono } = await import('hono')
  const { serve } = await import('@hono/node-server')
  const { handleMcpRequest, handleMcpGet, handleMcpDelete } = await import('./mcp-http-handler')
  const { attachSessionWebSocket } = await import('./session-ws')
  const { installUpgradeHandler } = await import('../server/ws')
  const app = new Hono()
  app.post('/mcp/:sessionId', handleMcpRequest)
  app.get('/mcp/:sessionId', handleMcpGet)
  app.delete('/mcp/:sessionId', handleMcpDelete)
  app.route('/', (await import('../hooks/routes')).createHooksRoutes())
  server = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s as never))
  })
  port = (server.address() as AddressInfo).port
  configMod.config.port = port
  attachSessionWebSocket(server as never)
  installUpgradeHandler(server as never)
}, 30_000)

afterAll(async () => {
  const { shutdownAll } = await import('./session-core')
  shutdownAll()
  await new Promise((r) => server.close(r))
  vi.unstubAllEnvs()
  try {
    fs.rmSync(state.home, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 })
  } catch (err) {
    if (process.platform !== 'win32') throw err
  }
}, 30_000)

interface Chat {
  client: Client
  sessionId: string
  /** The chat's settings directory, where the fake records what reached it. */
  dir: string
}

/** One chat for one test. It ends and the test's environment is restored
 *  whatever the test does, so a failure does not spill into the next test. */
async function withChat(
  create: Record<string, unknown>,
  run: (chat: Chat) => Promise<void>,
  env: Record<string, string> = {},
): Promise<void> {
  Object.assign(process.env, env)
  const { getSession } = await import('./session-core')
  const client = await Client.open(port)
  try {
    client.send({ type: 'session:create', token: 'tok-a', protocolVersion: 1, engine: 'antigravity', ...create })
    const created = await client.next((f) => f.type === 'session:created' || f.type === 'session:error')
    expect(created).toMatchObject({ type: 'session:created', engine: 'antigravity' })
    await run({ client, sessionId: created.sessionId, dir: getSession(created.sessionId)!.settingsDir })
  } finally {
    try {
      client.send({ type: 'session:end' })
    } catch {
      /* socket already closed */
    }
    client.close()
    for (const key of Object.keys(env)) delete process.env[key]
  }
}

/** The requests agy stored, in its transcript's order (USER_INPUT steps). */
async function storedRequests(sessionId: string): Promise<string[]> {
  const { getSession } = await import('./session-core')
  const conversation = getSession(sessionId)?.cliConversationId
  if (!conversation) return []
  const file = path.join(
    state.home,
    'antigravity-home',
    '.gemini',
    'antigravity-cli',
    'brain',
    conversation,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  )
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((step) => step.type === 'USER_INPUT')
    .map((step) => /<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>/.exec(step.content)?.[1] ?? '')
}

const receipt =
  (id: string, extra: (f: Frame) => boolean = () => true) =>
  (f: Frame) =>
    f.type === 'session:submission' && f.id === id && extra(f)

describe('Antigravity chat over the Bridge session WebSocket', () => {
  it('creates a chat, switches it to plan before the first message and runs the task read-only', async () => {
    const { getSession } = await import('./session-core')
    await withChat({ cwd: '/work/project', model: 'fake-google-model' }, async ({ client, sessionId }) => {
      const modes = await client.next((f) => f.type === 'session:claude-permissions' && f.available?.includes('plan'))
      expect(modes.available).toEqual(['default', 'plan'])

      // agy names the conversation at start but writes nothing until the first
      // turn: the mode change restarts the chat afresh, not on a missing conversation.
      await client.next((f) => f.type === 'session:conversation-id')
      // The user picks once the chat is idle: Bridge's own /mcp check at agy's
      // first prompt has ended.
      const { engineModeChangeBlocker } = await import('./permission-modes')
      await expect
        .poll(() => engineModeChangeBlocker(getSession(sessionId)!, 'plan'), { timeout: 20_000 })
        .toBeUndefined()
      const from = client.frames.length
      client.send({ type: 'session:change-claude-permission-mode', sessionId, mode: 'plan' })
      const restarted = await client.next((f) => f.type === 'session:restarted', 30_000, from)
      await client.next((f) => f.type === 'session:claude-permissions' && f.selected === 'plan', 20_000, from)
      expect(client.frames.slice(from).some((f) => f.type === 'session:exit' || f.type === 'session:error')).toBe(false)
      const session = getSession(restarted.sessionId)!
      const argv = JSON.parse(fs.readFileSync(path.join(session.settingsDir, 'fake-args.json'), 'utf8')) as string[]
      expect(argv).toEqual(expect.arrayContaining(['--mode', 'plan']))
      expect(argv).not.toContain('--conversation')

      // The task: plan refuses the edit, the read reaches the client.
      const send = async (data: string, submissionId: string) => {
        const at = client.frames.length
        client.send({ type: 'session:submitText', data, submissionId })
        await client.next(receipt(submissionId), 20_000, at)
        const busy = await client.next((f) => f.type === 'session:activity' && f.isWorking === true, 20_000, at)
        await client.next(
          (f) => f.type === 'session:activity' && f.isWorking === false,
          20_000,
          client.frames.indexOf(busy) + 1,
        )
      }
      await send('tool write', 'sub-write')
      expect(client.mcpCalls.map((f) => f.toolName)).not.toContain('Write')
      await send('tool read', 'sub-read')
      await expect.poll(() => client.mcpCalls.map((f) => f.toolName), { timeout: 20_000 }).toContain('Read')
      expect(client.mcpCalls.map((f) => f.toolName)).not.toContain('Write')
      expect(client.frames.some((f) => f.type === 'session:exit')).toBe(false)
    })
  }, 90_000)

  it('queues a message sent during a turn with its receipt and delivers it at once after Stop', async () => {
    // agy 1.5.20 sends no Stop hook after Ctrl+C (live 02.12): only its line and the prompt.
    await withChat(
      { cwd: '/work/queue' },
      async ({ client, dir }) => {
        client.send({ type: 'session:submitText', data: 'slow', submissionId: 'q-slow' })
        await expect.poll(() => fs.existsSync(path.join(dir, 'fake-slow.running')), { timeout: 20_000 }).toBe(true)
        const at = client.frames.length
        client.send({ type: 'session:submitText', data: 'after stop', submissionId: 'q-next' })
        // E4: Bridge's own receipt names the message and says it waits for the turn.
        const queued = await client.next(receipt('q-next'), 20_000, at)
        expect(queued).toMatchObject({ state: 'queued', cancelable: true, text: 'after stop' })
        await new Promise((resolve) => setTimeout(resolve, 500))
        // Not typed into agy's own queue, where a Ctrl+C would leave it unsent.
        expect(fs.existsSync(path.join(dir, 'fake-native-queue.txt'))).toBe(false)
        const stopped = Date.now()
        client.send({ type: 'session:interrupt' })
        const read = await client.next(
          receipt('q-next', (f) => f.state === 'read'),
          20_000,
          at,
        )
        expect(read.uuid).toEqual(expect.any(String))
        expect(Date.now() - stopped).toBeLessThan(10_000)
        await client.next(
          (f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries ?? []).includes('Fake response: after stop'),
          20_000,
          at,
        )
        expect(fs.existsSync(path.join(dir, 'fake-returned-input.txt'))).toBe(false)
      },
      { FAKE_AGY_CANCEL: 'screen' },
    )
  }, 90_000)

  it('delivers a message and a command sent during a turn in the order they were sent, after Stop', async () => {
    await withChat(
      { cwd: '/work/order' },
      async ({ client, sessionId, dir }) => {
        client.send({ type: 'session:submitText', data: 'slow', submissionId: 'o-slow' })
        await expect.poll(() => fs.existsSync(path.join(dir, 'fake-slow.running')), { timeout: 20_000 }).toBe(true)
        const at = client.frames.length
        client.send({ type: 'session:submitText', data: 'first', submissionId: 'o-1' })
        client.send({ type: 'session:submitText', data: '/compact', submissionId: 'o-2' })
        // Both wait with Bridge: the command is not typed into agy's own queue.
        expect(await client.next(receipt('o-2'), 20_000, at)).toMatchObject({ state: 'queued', cancelable: true })
        await new Promise((resolve) => setTimeout(resolve, 500))
        expect(fs.existsSync(path.join(dir, 'fake-native-queue.txt'))).toBe(false)
        client.send({ type: 'session:interrupt' })
        await client.next(
          receipt('o-1', (f) => f.state === 'read'),
          20_000,
          at,
        )
        const compacted = await client.next(
          receipt('o-2', (f) => f.committed === true),
          20_000,
          at,
        )
        expect(compacted.warning).toBeUndefined()
        expect(await storedRequests(sessionId)).toEqual(['slow', 'first', '/compact'])
        expect(fs.existsSync(path.join(dir, 'fake-returned-input.txt'))).toBe(false)
      },
      { FAKE_AGY_CANCEL: 'screen' },
    )
  }, 90_000)

  it('keeps a mention sent during a turn and delivers it after Stop instead of losing it in the input line', async () => {
    await withChat(
      { cwd: '/work/mention' },
      async ({ client, sessionId, dir }) => {
        client.send({ type: 'session:submitText', data: 'slow', submissionId: 'm-slow' })
        await expect.poll(() => fs.existsSync(path.join(dir, 'fake-slow.running')), { timeout: 20_000 }).toBe(true)
        const at = client.frames.length
        client.send({ type: 'session:submitText', data: '@notes.txt summarize', submissionId: 'm-1' })
        expect(await client.next(receipt('m-1'), 20_000, at)).toMatchObject({ state: 'queued' })
        await new Promise((resolve) => setTimeout(resolve, 500))
        client.send({ type: 'session:interrupt' })
        const read = await client.next(
          receipt('m-1', (f) => f.state === 'read'),
          20_000,
          at,
        )
        expect(read.uuid).toEqual(expect.any(String))
        expect(await storedRequests(sessionId)).toEqual(['slow', '@notes.txt summarize'])
        // agy puts a line queued in its own queue back into its input on Ctrl+C.
        expect(fs.existsSync(path.join(dir, 'fake-returned-input.txt'))).toBe(false)
      },
      { FAKE_AGY_CANCEL: 'screen' },
    )
  }, 90_000)

  it("holds a message sent while agy's /rewind picker is open and delivers it once the picker closes", async () => {
    await withChat({ cwd: '/work/picker' }, async ({ client, sessionId }) => {
      client.send({ type: 'session:submitText', data: 'first', submissionId: 'p-1' })
      await client.next(receipt('p-1', (f) => f.state === 'read'))
      client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'p-rewind' })
      await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: 'not into the picker', submissionId: 'p-2' })
      expect(await client.next(receipt('p-2'), 20_000, at)).toMatchObject({ state: 'queued' })
      // The chat says why it waits; nothing reached agy.
      const waiting = await client.next(
        receipt('p-2', (f) => /picker/.test(f.warning ?? '')),
        20_000,
        at,
      )
      expect(waiting.state).toBe('queued')
      expect(await storedRequests(sessionId)).toEqual(['first'])
      client.send({ type: 'session:input', data: '\x1b' })
      await client.next(receipt('p-rewind', (f) => f.committed === true))
      await client.next(
        receipt('p-2', (f) => f.state === 'read'),
        20_000,
        at,
      )
      expect(await storedRequests(sessionId)).toEqual(['first', 'not into the picker'])
    })
  }, 90_000)

  it("settles the chat's /compact by agy's compaction step and marks it manual", async () => {
    await withChat({ cwd: '/work/compact' }, async ({ client }) => {
      client.send({ type: 'session:submitText', data: 'hello', submissionId: 'c-hello' })
      await client.next(receipt('c-hello', (f) => f.state === 'read'))
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: '/compact', submissionId: 'c-compact' })
      const done = await client.next(
        receipt('c-compact', (f) => f.committed === true),
        20_000,
        at,
      )
      expect(done.warning).toBeUndefined()
      const boundary = await client.next(
        (f) => f.type === 'jsonl:entries' && (f.entries ?? []).some((e: any) => e.subtype === 'compact_boundary'),
        20_000,
        at,
      )
      const entry = boundary.entries.find((e: any) => e.subtype === 'compact_boundary')
      expect(entry.compactMetadata).toEqual({ trigger: 'manual' })
    })
  }, 90_000)

  it("shows the message sent after agy's /rewind as a new branch from the message rewound to", async () => {
    await withChat({ cwd: '/work/rewind' }, async ({ client, dir }) => {
      const entries = () => client.frames.filter((f) => f.type === 'jsonl:entries').flatMap((f) => f.entries ?? [])
      const prompt = (text: string) =>
        entries().filter((e: any) => e.type === 'user' && e.message?.content?.[0]?.text === text)
      for (const [text, id] of [
        ['first', 'r-1'],
        ['second', 'r-2'],
      ]) {
        client.send({ type: 'session:submitText', data: text, submissionId: id })
        await client.next(receipt(id!, (f) => f.state === 'read'))
        await expect.poll(() => JSON.stringify(entries()), { timeout: 20_000 }).toContain(`Fake response: ${text}`)
      }
      client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'r-rewind' })
      await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
      // In agy's picker: one up from "(current)" is "second", then Enter.
      client.send({ type: 'session:input', data: '\x1b[A' })
      await new Promise((resolve) => setTimeout(resolve, 200))
      client.send({ type: 'session:input', data: '\r' })
      await expect.poll(() => fs.existsSync(path.join(dir, 'fake-rewound.txt')), { timeout: 20_000 }).toBe(true)
      // The command ran once agy's picker closed: its queue item is settled.
      await client.next(receipt('r-rewind', (f) => f.committed === true))
      client.send({ type: 'session:submitText', data: 'third', submissionId: 'r-3' })
      await client.next(
        receipt('r-3', (f) => f.state === 'read'),
        20_000,
      )
      await expect.poll(() => JSON.stringify(entries()), { timeout: 20_000 }).toContain('Fake response: third')
      const [second] = prompt('second')
      const [third] = prompt('third')
      // A sibling of the message rewound to: the chat drops the branch left behind.
      expect(third.parentUuid).toBe(second.parentUuid)
      expect(third.uuid).not.toBe(second.uuid)
    })
  }, 90_000)

  it('puts an idle chat to sleep and wakes it on the same agy conversation by the next message', async () => {
    const { getSession } = await import('./session-core')
    const { sweepIdleSessions } = await import('./session-hibernation')
    await withChat({ cwd: '/work/sleep' }, async ({ client, sessionId }) => {
      client.send({ type: 'session:submitText', data: 'before sleep', submissionId: 'h-1' })
      await client.next(receipt('h-1', (f) => f.state === 'read'))
      const first = getSession(sessionId)!
      const conversation = first.cliConversationId
      expect(conversation).toEqual(expect.any(String))
      const at = client.frames.length
      // An hour later the sweep finds the chat idle.
      await expect.poll(() => sweepIdleSessions(Date.now() + 3_600_000), { timeout: 20_000 }).toBeGreaterThan(0)
      await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 20_000, at)
      await expect.poll(() => first.state, { timeout: 20_000 }).toBe('exited')
      client.send({ type: 'session:submitText', data: 'after sleep', submissionId: 'h-2' })
      const restarted = await client.next((f) => f.type === 'session:restarted', 30_000, at)
      const read = await client.next(
        receipt('h-2', (f) => f.state === 'read'),
        30_000,
        at,
      )
      expect(read.uuid).toEqual(expect.any(String))
      const woken = getSession(restarted.sessionId)!
      expect(woken.cliConversationId).toBe(conversation)
      expect(woken.settingsDir).toBe(first.settingsDir)
      const argv = JSON.parse(fs.readFileSync(path.join(woken.settingsDir, 'fake-args.json'), 'utf8')) as string[]
      expect(argv).toEqual(expect.arrayContaining(['--conversation', conversation!]))
    })
  }, 90_000)
  it('closes a /compact agy declines with its reason, and the next /compact settles its own receipt', async () => {
    await withChat({ cwd: '/work/nothing' }, async ({ client }) => {
      client.send({ type: 'session:submitText', data: '/compact', submissionId: 'k-1' })
      const declined = await client.next(receipt('k-1', (f) => f.state === 'cancelled'))
      expect(declined.warning).toMatch(/nothing to compact/i)
      client.send({ type: 'session:submitText', data: 'hello', submissionId: 'k-hello' })
      await client.next(receipt('k-hello', (f) => f.state === 'read'))
      client.send({ type: 'session:submitText', data: '/compact', submissionId: 'k-2' })
      await client.next(receipt('k-2', (f) => f.committed === true))
      expect(client.frames.some(receipt('k-1', (f) => f.committed === true))).toBe(false)
    })
  }, 90_000)

  it("leaves no draft behind arrows pressed in agy's picker that Esc closed", async () => {
    await withChat({ cwd: '/work/arrows' }, async ({ client, sessionId }) => {
      client.send({ type: 'session:submitText', data: 'first', submissionId: 'a-1' })
      await client.next(receipt('a-1', (f) => f.state === 'read'))
      client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'a-rewind' })
      await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
      client.send({ type: 'session:input', data: '\x1b[A' })
      await new Promise((resolve) => setTimeout(resolve, 200))
      client.send({ type: 'session:input', data: '\x1b' })
      await client.next(receipt('a-rewind', (f) => f.committed === true))
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: 'after the picker', submissionId: 'a-2' })
      await client.next(
        receipt('a-2', (f) => f.state === 'read'),
        20_000,
        at,
      )
      expect(client.frames.slice(at).some(receipt('a-2', (f) => /draft/.test(f.warning ?? '')))).toBe(false)
      expect(await storedRequests(sessionId)).toEqual(['first', 'after the picker'])
    })
  }, 90_000)
  it("delivers a message after a command whose output leaves agy's footer unchanged", async () => {
    await withChat({ cwd: '/work/help' }, async ({ client, sessionId, dir }) => {
      client.send({ type: 'session:submitText', data: 'first', submissionId: 'w-1' })
      await client.next(receipt('w-1', (f) => f.state === 'read'))
      client.send({ type: 'session:submitText', data: '/help', submissionId: 'w-help' })
      await client.next((f) => f.type === 'session:output' && String(f.data).includes('Shortcuts:'))
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: 'after help', submissionId: 'w-2' })
      // Bridge asks agy to repaint; its footer comes back and the message goes.
      await client.next(
        receipt('w-2', (f) => f.state === 'read'),
        20_000,
        at,
      )
      expect(fs.existsSync(path.join(dir, 'fake-resized.txt'))).toBe(true)
      expect(await storedRequests(sessionId)).toEqual(['first', 'after help'])
    })
  }, 90_000)
})
