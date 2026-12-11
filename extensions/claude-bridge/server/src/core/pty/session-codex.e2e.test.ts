// End-to-end: a codex chat through the real Bridge session WebSocket, the real
// MCP HTTP handler (Bearer + tool-call pipeline to the client) and the real
// codex runtime, with test-support/fake-codex.mjs in place of the codex binary.
// Only identity (token lookup) and DuckDB are stubbed; HOME is a temp dir.
import 'reflect-metadata'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

const state = vi.hoisted(() => {
  const nodeOs = require('node:os') as typeof import('node:os')
  const nodePath = require('node:path') as typeof import('node:path')
  const nodeFs = require('node:fs') as typeof import('node:fs')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'codex-e2e-'))
  return {
    home,
    agentSettings: new Map<string, string>(),
    sessionTokens: [] as unknown[][],
  }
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
  resolveToken: async (token: string) =>
    token === 'tok-a'
      ? { userName: 'alice', tokenId: 'tid-a' }
      : token === 'tok-b'
        ? { userName: 'bob', tokenId: 'tid-b' }
        : null,
}))
vi.mock('../stats/database/lifecycle', () => ({
  getDataDir: () => require('node:path').join(state.home, 'data'),
  getDb: async () => ({
    run: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO user_agent_settings')) state.agentSettings.set(String(params[0]), String(params[1]))
      if (sql.includes('INSERT INTO session_tokens')) state.sessionTokens.push(params)
    },
    runAndReadAll: async (sql: string, params: unknown[] = []) => ({
      getRowObjects: () =>
        sql.includes('user_agent_settings') && state.agentSettings.has(String(params[0]))
          ? [{ default_engine: state.agentSettings.get(String(params[0])) }]
          : [],
    }),
  }),
}))
vi.mock('../stats/database/write-lock', () => ({ withStatsWrite: async (fn: () => Promise<unknown>) => fn() }))

const FAKE_CODEX = fileURLToPath(new URL('../../../test-support/fake-codex.mjs', import.meta.url))

type Frame = Record<string, any> & { type: string }

class Client {
  private static readonly sockets = new Set<WebSocket>()
  readonly frames: Frame[] = []
  private waiters: Array<{ pred: (f: Frame) => boolean; resolve: (f: Frame) => void }> = []
  /** Answers every mcp:call like the KaminIDE host would. */
  mcpReply: (frame: Frame) => unknown = (f) => ({ content: [{ type: 'text', text: `host ran ${f.toolName}` }] })
  readonly mcpCalls: Frame[] = []

  private constructor(readonly ws: WebSocket) {
    Client.sockets.add(ws)
    ws.once('close', () => Client.sockets.delete(ws))
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as Frame
      this.frames.push(frame)
      if (frame.type === 'mcp:call') {
        this.mcpCalls.push(frame)
        this.send({
          type: 'mcp:response',
          requestId: frame.requestId,
          ...(frame.taskOwner ? { taskOwner: frame.taskOwner, sessionId: frame.sessionId } : {}),
          result: this.mcpReply(frame),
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

  /** An assertion can skip close(), and an ended session no longer owns its
   * socket. Release test-owned transports even when shutdownAll cannot find them. */
  static async closeAll(): Promise<void> {
    await Promise.all(
      [...Client.sockets].map(
        (ws) =>
          new Promise<void>((resolve) => {
            ws.once('close', () => resolve())
            // Flush any queued session:end before the close handshake, just
            // as an ordinary client does. Destroying the transport here can
            // discard the frame and leave a live binding for the next test.
            ws.close()
          }),
      ),
    )
  }

  send(msg: Frame): void {
    this.ws.send(JSON.stringify(msg))
  }

  next(pred: (f: Frame) => boolean, timeoutMs = 10_000, from = 0): Promise<Frame> {
    const seen = this.frames.slice(from).find(pred)
    if (seen) return Promise.resolve(seen)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for frame; got ${this.types()}`)), timeoutMs)
      this.waiters.push({ pred, resolve: (f) => (clearTimeout(timer), resolve(f)) })
    })
  }

  types(): string {
    return this.frames.map((f) => f.type).join(',')
  }

  entries(): Array<Record<string, any>> {
    return this.frames.filter((f) => f.type === 'jsonl:entries').flatMap((f) => f.entries)
  }

  async entry(pred: (e: Record<string, any>) => boolean, timeoutMs = 10_000): Promise<Record<string, any>> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const hit = this.entries().find(pred)
      if (hit) return hit
      if (Date.now() > deadline)
        throw new Error(`entry not seen; have ${JSON.stringify(this.entries()).slice(0, 2000)}`)
      await new Promise((r) => setTimeout(r, 25))
    }
  }

  close(): void {
    this.ws.close()
  }

  async end(sessionId: string): Promise<void> {
    const { eventBus } = await import('../events/bus')
    // Sending a frame is not an acknowledgement: runtime.close() may otherwise
    // beat session:end and restart a binding that is still alive on the server.
    await new Promise<void>((resolve) => {
      const off = eventBus.on('session:destroyed', (event) => {
        if ((event.data as { sessionId: string }).sessionId !== sessionId) return
        off()
        resolve()
      })
      this.send({ type: 'session:end' })
    })
  }
}

const text = (e: Record<string, any>): string =>
  typeof e.message?.content === 'string'
    ? e.message.content
    : (e.message?.content ?? []).map((b: any) => b.text ?? b.thinking ?? JSON.stringify(b.content ?? '')).join('')

let port = 0
let server: import('node:http').Server
let runtimeMod: typeof import('../codex/codex-runtime')
let configMod: typeof import('../config')
let app: import('hono').Hono
// Scripted `claude auth status`: tests here never spawn the real Claude CLI.
let claudeMonitor: import('../engine/engine-auth').ClaudeAuthMonitor

function newRuntime(
  extraEnv: Record<string, string> = {},
  restartPolicy?: import('../codex/codex-host').RestartPolicy,
) {
  return new runtimeMod.CodexRuntime({
    restartPolicy,
    home: path.join(state.home, 'codex-home'),
    command: { command: process.execPath, args: [FAKE_CODEX] },
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
    extraEnv: { FAKE_CODEX_LOGGED_IN: '1', FAKE_CODEX_LOGIN_DELAY_MS: '50', ...extraEnv },
  })
}

async function createChat(client: Client, extra: Frame | Record<string, unknown> = {}) {
  client.send({ type: 'session:create', token: 'tok-a', protocolVersion: 1, cwd: '/work/project', ...extra })
  return client.next((f) => f.type === 'session:created' || f.type === 'session:error')
}

async function say(client: Client, message: string, submissionId: string) {
  const from = client.frames.length
  client.send({ type: 'session:submitText', data: message, submissionId })
  const receipt = await client.next((f) => f.type === 'session:submission' && f.id === submissionId, 10_000, from)
  return receipt
}

beforeAll(async () => {
  configMod = await import('../config')
  runtimeMod = await import('../codex/codex-runtime')
  runtimeMod.setCodexRuntimeForTests(newRuntime())
  const engineAuthMod = await import('../engine/engine-auth')
  const { eventBus } = await import('../events/bus')
  claudeMonitor = new engineAuthMod.ClaudeAuthMonitor({
    probe: async () => ({ loggedIn: false }),
    onChange: (loggedIn) => eventBus.emit('claude:account-updated', { engine: 'claude', loggedIn }),
  })
  claudeMonitor.record({ loggedIn: false })
  engineAuthMod.setClaudeAuthForTests(claudeMonitor)
  const { Hono } = await import('hono')
  const { serve } = await import('@hono/node-server')
  const { handleMcpRequest, handleMcpGet, handleMcpDelete } = await import('./mcp-http-handler')
  const { attachSessionWebSocket } = await import('./session-ws')
  const { installUpgradeHandler } = await import('../server/ws')
  const { registerCodexAccountRoutes } = await import('../dashboard/controllers/codex-account')
  app = new Hono()
  app.post('/mcp/:sessionId', handleMcpRequest)
  app.get('/mcp/:sessionId', handleMcpGet)
  app.delete('/mcp/:sessionId', handleMcpDelete)
  registerCodexAccountRoutes(app, () => runtimeMod.codexRuntime())
  // CLI lifecycle hooks (prompt readiness of the fake Claude), as in production.
  app.route('/', (await import('../hooks/routes')).createHooksRoutes())
  server = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s as never))
  })
  port = (server.address() as AddressInfo).port
  configMod.config.port = port
  attachSessionWebSocket(server as never)
  installUpgradeHandler(server as never)
}, 30_000)

afterEach(() => Client.closeAll())

afterAll(async () => {
  await Client.closeAll()
  const { shutdownAll } = await import('./session-core')
  await shutdownAll()
  await runtimeMod.shutdownCodexRuntime()
  await new Promise((r) => server.close(r))
  // Windows: a just-stopped CLI (fake Claude under ConPTY, the app-server) can
  // hold its directory past the retries; a leftover temp dir is not a failure.
  try {
    fs.rmSync(state.home, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 })
  } catch (err) {
    if (process.platform !== 'win32') throw err
  }
}, 30_000)

describe('codex chat over the Bridge session WebSocket', () => {
  it.each([
    [undefined, 'read-only', 'never', 'readOnly'],
    ['ask', 'danger-full-access', 'never', 'externalSandbox'],
    ['readOnly', 'read-only', 'never', 'readOnly'],
    ['acceptEdits', 'danger-full-access', 'never', 'externalSandbox'],
    ['dontAsk', 'danger-full-access', 'never', 'externalSandbox'],
    ['bypassPermissions', 'danger-full-access', 'never', 'externalSandbox'],
  ])(
    'workspace policy %s reaches thread start and a live turn change',
    async (mode, sandbox, approvalPolicy, type) => {
      const client = await Client.open(port)
      const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
      const calls = () =>
        fs
          .readFileSync(rpcFile, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      const created = await createChat(client, { engine: 'codex', workspacePermission: mode })
      try {
        expect(
          calls()
            .filter((call) => call.method === 'thread/start')
            .at(-1),
        ).toMatchObject({
          sandbox,
          approvalPolicy,
          instructions: expect.stringContaining('Bridge MCP tools access the user workspace on a remote client host.'),
        })
        // Observe a turn in the opposite mode before restoring the original one.
        const opposite = type === 'readOnly' ? 'bypassPermissions' : 'readOnly'
        client.send({ type: 'session:workspace-permission', sessionId: created.sessionId, mode: opposite })
        await say(client, `opposite ${mode}`, `opposite-${mode}`)
        await client.entry((entry) => text(entry).startsWith(`echo: opposite ${mode}`))
        expect(
          calls()
            .filter((call) => call.method === 'turn/start')
            .at(-1),
        ).toMatchObject({
          approvalPolicy: 'never',
          sandboxPolicy:
            opposite === 'readOnly'
              ? { type: 'readOnly', networkAccess: false }
              : { type: 'externalSandbox', networkAccess: 'enabled' },
        })
        client.send({ type: 'session:workspace-permission', sessionId: created.sessionId, mode: mode ?? 'readOnly' })
        await say(client, `permission ${mode}`, `permission-${mode}`)
        await client.entry((entry) => text(entry).startsWith(`echo: permission ${mode}`))
        expect(
          calls()
            .filter((call) => call.method === 'turn/start')
            .at(-1),
        ).toMatchObject({
          approvalPolicy,
          sandboxPolicy: { type, networkAccess: type === 'readOnly' ? false : 'enabled' },
        })
      } finally {
        await client.end(created.sessionId)
        client.close()
      }
    },
    30_000,
  )

  it('restores workspace policy on a live reattach and a cold thread resume', async () => {
    let client = await Client.open(port)
    const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const calls = () =>
      fs
        .readFileSync(rpcFile, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    let sessionId = ''
    try {
      const created = await createChat(client, { engine: 'codex', workspacePermission: 'readOnly' })
      sessionId = created.sessionId
      await say(client, 'policy initial', 'policy-initial')
      await client.entry((entry) => text(entry).startsWith('echo: policy initial'))
      const { conversationId } = await client.next((frame) => frame.type === 'session:conversation-id')
      const resume = {
        type: 'session:resume',
        token: 'tok-a',
        protocolVersion: 1,
        cwd: '/work/project',
        conversationId,
      }
      client.close()
      client = await Client.open(port)
      client.send({ ...resume, workspacePermission: 'ask' })
      expect(await client.next((frame) => frame.type === 'session:created')).toMatchObject({
        reattached: true,
        sessionId,
      })
      await say(client, 'policy reattached', 'policy-reattached')
      await client.entry((entry) => text(entry).startsWith('echo: policy reattached'))
      expect(
        calls()
          .filter((call) => call.method === 'turn/start')
          .at(-1),
      ).toMatchObject({
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' },
      })
      await client.end(sessionId)
      client.close()
      client = await Client.open(port)
      client.send({ ...resume, workspacePermission: 'acceptEdits' })
      const cold = await client.next((frame) => frame.type === 'session:created')
      sessionId = cold.sessionId
      expect(cold.reattached).not.toBe(true)
      expect(
        calls()
          .filter((call) => call.method === 'thread/resume')
          .at(-1),
      ).toMatchObject({
        sandbox: 'danger-full-access',
        approvalPolicy: 'never',
      })
      await say(client, 'policy resumed', 'policy-resumed')
      await client.entry((entry) => text(entry).startsWith('echo: policy resumed'))
      expect(
        calls()
          .filter((call) => call.method === 'turn/start')
          .at(-1),
      ).toMatchObject({
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' },
      })
    } finally {
      if (sessionId) await client.end(sessionId)
      client.close()
    }
  }, 30_000)

  it('releases a test-owned socket even after the session registry has retired its binding', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    await client.end(created.sessionId)
    // session:end retires the binding, not its transport. A failed assertion
    // here used to leave a socket that shutdownAll cannot close, blocking the
    // HTTP server's afterAll. The failure hook owns these sockets independently.
    expect(client.ws.readyState).toBe(WebSocket.OPEN)
    await Client.closeAll()
    expect(client.ws.readyState).toBe(WebSocket.CLOSED)
  })

  let threadId = ''

  it('creates a codex chat, streams the answer and writes the normalized transcript', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    expect(created).toMatchObject({
      type: 'session:created',
      engine: 'codex',
      model: 'gpt-fake',
    })
    expect(await client.next((f) => f.type === 'agent:preferences')).toMatchObject({ defaultEngine: 'claude' })

    expect(await say(client, 'hello codex', 'sub-1')).toMatchObject({ state: 'read' })
    const answer = await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: hello codex'))
    expect(answer).toMatchObject({ engine: 'codex', message: { model: 'gpt-fake' } })
    expect(text(answer)).toBe('echo: hello codex [model=gpt-fake effort=medium]')
    const user = await client.entry((e) => e.type === 'user' && text(e) === 'hello codex')
    expect(answer.parentUuid).toBe(user.uuid)

    const conv = await client.next((f) => f.type === 'session:conversation-id')
    threadId = conv.conversationId
    const stub = await client.next((f) => f.type === 'streaming:entry')
    expect(stub.entry).toMatchObject({ __streaming: true, message: { id: answer.message.id } })
    expect(client.frames.some((f) => f.type === 'streaming:delta' && f.msgId === answer.message.id)).toBe(true)
    const activity = client.frames.filter((f) => f.type === 'session:activity').map((f) => f.isWorking)
    expect(activity).toContain(true)
    expect(activity.at(-1)).toBe(false)

    // The transcript lives where the watcher (and resume lookup) expects it.
    const slugDirs = fs.readdirSync(path.join(state.home, '.claude', 'projects'))
    const file = slugDirs
      .map((d) => path.join(state.home, '.claude', 'projects', d, `${threadId}.jsonl`))
      .find((f) => fs.existsSync(f))!
    const lines = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(lines.every((l) => l.engine === 'codex' && l.sessionId === threadId)).toBe(true)
    await vi.waitFor(() => expect(state.sessionTokens.some((p) => p[0] === threadId && p[6] === 'codex')).toBe(true))

    // The lockdown reached the shared app-server.
    const overrides = JSON.parse(
      fs.readFileSync(path.join(state.home, 'codex-home', 'fake-state', 'last-overrides.json'), 'utf8'),
    ) as string[]
    expect(overrides).toContain('features.shell_tool=false')
    expect(overrides).toContain('web_search="live"')
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('a lone Escape typed in the console stops the turn; an escape sequence does not', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, '/fake-slow', 'esc-1')
    await client.next((f) => f.type === 'streaming:entry' && f.entry.message.content[0].text.length > 0)
    const interrupted = (e: any) => e.type === 'system' && e.interruptedByUser === true
    const from = client.frames.length
    // Arrow keys and other sequences start with ESC; only Escape itself stops.
    client.send({ type: 'session:input', data: '\x1b[A' })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(client.frames.slice(from).some((f: any) => f.type === 'jsonl:entries' && f.entries?.some(interrupted))).toBe(
      false,
    )
    client.send({ type: 'session:input', data: '\x1b' })
    await client.entry(interrupted)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('a message sent during a turn waits for its end; the clarification steers it in; Escape returns the rest', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    const rpc = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const calls = (method: string) =>
      fs
        .readFileSync(rpc, 'utf8')
        .split('\n')
        .filter((line) => line.includes(`"method":"${method}"`)).length
    const receipt = (id: string, state: string, from = 0) =>
      client.next((f) => f.type === 'session:submission' && f.id === id && f.state === state, 10_000, from)
    await say(client, '/fake-slow', 'slow-1')
    await client.next((f) => f.type === 'streaming:entry' && f.entry.message.content[0].text.length > 0)
    const starts = calls('turn/start')
    const steers = calls('turn/steer')
    // As in a Claude or Antigravity chat: it waits, nothing reaches the thread.
    client.send({ type: 'session:submitText', data: 'after the turn', submissionId: 'later' })
    expect(await receipt('later', 'queued')).toMatchObject({ cancelable: true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect([calls('turn/start'), calls('turn/steer')]).toEqual([starts, steers])
    // The clarification goes into the running turn (codex turn/steer).
    client.send({ type: 'session:submitText', data: 'clarify now', submissionId: 'steer' })
    client.send({ type: 'session:submission-action', id: 'steer', action: 'steer' })
    await receipt('steer', 'read')
    expect([calls('turn/start'), calls('turn/steer')]).toEqual([starts, steers + 1])
    await client.entry((e) => e.type === 'user' && text(e) === 'clarify now')
    // Stop ends the turn: the waiting message runs as its own turn.
    client.send({ type: 'session:interrupt' })
    await receipt('later', 'read')
    await client.entry((e) => text(e).startsWith('echo: after the turn'))
    expect(calls('turn/start')).toBe(starts + 1)
    // Escape takes back what still waits; it is never sent.
    await say(client, '/fake-slow', 'slow-2')
    const mark = client.frames.length
    client.send({ type: 'session:submitText', data: 'take it back', submissionId: 'back' })
    await receipt('back', 'queued', mark)
    client.send({ type: 'session:interrupt', returnQueue: true })
    expect(await receipt('back', 'cancelled', mark)).toMatchObject({ rejected: true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(client.entries().some((e) => text(e).includes('take it back'))).toBe(false)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('publishes the account window on admission before any model turn', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    const frame = await client.next((f) => f.type === 'session:usage' && f.usage.engine === 'codex')
    expect(client.frames.indexOf(created)).toBeLessThan(client.frames.indexOf(frame))
    expect(frame.usage.windows).toEqual([expect.objectContaining({ percent: 17 })])
    client.send({ type: 'session:end' })
    client.close()
  })

  it('applies a model-supported deployment default to a fresh chat and its first turn', async () => {
    vi.stubEnv('BRIDGE_CODEX_DEFAULT_EFFORT', 'xhigh')
    try {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_EXTENDED_DEFAULT_EFFORTS: '1' }))
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      expect(created).toMatchObject({ model: 'gpt-fake', effort: 'xhigh' })
      await say(client, 'first request', 'configured-default')
      await client.entry((e) => e.subtype === 'codex_turn_request' && e.requestedEffort === 'xhigh')
      client.send({ type: 'session:end' })
      client.close()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime())
      const limited = await Client.open(port)
      expect(await createChat(limited, { engine: 'codex' })).toMatchObject({ effort: 'medium' })
      limited.send({ type: 'session:end' })
      limited.close()
    } finally {
      vi.unstubAllEnvs()
    }
  }, 30_000)

  it('feeds Bridge Console a live log of the thread and replays it to a reattached client', async () => {
    const consoleText = (c: Client) =>
      c.frames
        .filter((f) => f.type === 'session:output')
        .map((f) => String(f.data))
        .join('')
    const client = await Client.open(port)
    expect(await createChat(client, { engine: 'codex' })).toMatchObject({ engine: 'codex' })
    // First frame: without any session:output the console stays on "Connecting to session…".
    await client.next((f) => f.type === 'session:output' && String(f.data).includes('ChatGPT (codex)'))
    expect(consoleText(client)).toContain('model gpt-fake')

    await say(client, 'hello console', 'sub-console')
    await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: hello console'))
    await vi.waitFor(() => expect(consoleText(client)).toContain('turn completed'), { timeout: 5_000 })
    const log = consoleText(client)
    expect(log).toContain('hello console')
    expect(log).toContain('echo: hello console')
    expect(log).not.toMatch(/[^\r]\n/)

    // A second window on the same live chat gets the console back at once.
    const conv = await client.next((f) => f.type === 'session:conversation-id')
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, conversationId: conv.conversationId })
    const replay = await again.next((f) => f.type === 'session:output')
    const attached = await again.next((f) => f.type === 'session:created' && f.reattached === true)
    // The client drops terminal bytes until this handshake authenticates the tab.
    expect(again.frames.indexOf(attached)).toBeLessThan(again.frames.indexOf(replay))
    // Byte-exact: the reply streamed mid-line, and the replay must not split it.
    expect(replay.data).toBe(consoleText(client))
    again.send({ type: 'session:end' })
    again.close()
    client.close()
  }, 30_000)

  it('tells a reattached client that the turn which ended meanwhile is over', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, 'turn while away', 'sub-away')
    await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: turn while away'))
    const conv = await client.next((f) => f.type === 'session:conversation-id')
    // The window that saw `working` is gone; the edge back to idle went to it only.
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, conversationId: conv.conversationId })
    const state = await again.next((f) => f.type === 'session:activity')
    expect(state).toMatchObject({ isWorking: false, promptReady: true, hookDriven: true })
    again.send({ type: 'session:end' })
    again.close()
    client.close()
  }, 30_000)

  it('runs Bridge MCP tools through the real handler, per-session Bearer and host round trip', async () => {
    const a = await Client.open(port)
    const b = await Client.open(port)
    await createChat(a, { engine: 'codex' })
    b.send({ type: 'session:create', token: 'tok-b', engine: 'codex', protocolVersion: 1 })
    await b.next((f) => f.type === 'session:created')
    a.mcpReply = () => ({ content: [{ type: 'text', text: 'body of /work/project/a.txt' }] })
    b.mcpReply = () => ({ content: [{ type: 'text', text: 'B only' }] })

    await Promise.all([
      say(a, '/fake-mcp Read {"file_path":"/work/project/a.txt"}', 'mcp-a'),
      say(b, '/fake-mcp Read {"file_path":"/b.txt"}', 'mcp-b'),
    ])
    const result = await a.entry(
      (e) => e.type === 'user' && Array.isArray(e.message?.content) && e.message.content[0]?.type === 'tool_result',
    )
    expect(JSON.stringify(result)).toContain('body of /work/project/a.txt')
    const call = await a.entry((e) => e.type === 'assistant' && e.message?.content?.[0]?.type === 'tool_use')
    expect(call.message.content[0]).toMatchObject({
      name: 'mcp__bridge__Read',
      input: { file_path: '/work/project/a.txt' },
    })
    await b.entry((e) => JSON.stringify(e).includes('B only'))

    // Each chat's tool call reached only its own client.
    expect(a.mcpCalls.map((f) => f.input)).toEqual([{ file_path: '/work/project/a.txt' }])
    expect(b.mcpCalls.map((f) => f.input)).toEqual([{ file_path: '/b.txt' }])
    expect(JSON.stringify(a.entries())).not.toContain('B only')
    for (const c of [a, b]) {
      c.send({ type: 'session:end' })
      c.close()
    }
  }, 30_000)

  it('gates the first Codex MCP tool at the client hook before dispatch and retains post-tool ordering', async () => {
    const { getProjectSyncDir, getUserSyncDir } = await import('../sync/storage')
    const owner = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
    const cwd = path.join(state.home, 'synthetic-hook-project')
    const project = getProjectSyncDir(owner, cwd)
    const user = getUserSyncDir(owner)
    fs.mkdirSync(project, { recursive: true })
    fs.mkdirSync(user, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })
    const fixture = path.join(cwd, 'decision.cjs')
    fs.writeFileSync(
      fixture,
      "process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: process.argv[2] === 'restricted.txt' ? 'deny' : 'allow' } }))",
    )
    const handler = { type: 'command', command: process.execPath, args: [fixture] }
    const index = path.join(project, 'codex-tool-hooks.json')
    const previous = fs.existsSync(index) ? fs.readFileSync(index) : null
    fs.writeFileSync(
      index,
      JSON.stringify([
        {
          id: 'guard@fixture',
          sourceRoot: cwd,
          hooks: {
            PostToolUse: [{ matcher: 'Read', hooks: [handler] }],
            PostToolUseFailure: [{ matcher: 'Read', hooks: [handler] }],
            PreToolUse: [{ matcher: 'Read|project_sessions_list|read_mcp_resource', hooks: [handler] }],
          },
        },
      ]),
    )
    const projectSettings = path.join(project, 'settings.json')
    fs.writeFileSync(
      projectSettings,
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Grep', hooks: [handler] }] } }),
    )
    const a = await Client.open(port)
    const b = await Client.open(port)
    const hookEvents: string[] = []
    const replies: Promise<void>[] = []
    const execFixture = promisify(execFile)
    a.ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw))
      if (frame.type !== 'hook:execute') return
      hookEvents.push(frame.event)
      replies.push(
        (async () => {
          expect(frame.command).toBe(process.execPath)
          expect(frame.args).toEqual([fixture])
          expect(frame.cwd).toBe(cwd)
          const name = frame.payload.tool_input.file_path ?? 'restricted.txt'
          const output =
            frame.event === 'PreToolUse' ? (await execFixture(process.execPath, [fixture, name], { cwd })).stdout : ''
          a.send({
            type: 'hook:response',
            requestId: frame.requestId,
            result: { exitCode: 0, outcome: 'success', stdout: output, stderr: '', durationMs: 1 },
          })
        })(),
      )
    })
    try {
      const session = await createChat(a, { engine: 'codex', cwd, codexHookProtocol: 1 })
      expect(session.type).toBe('session:created')
      const { getSession } = await import('./session-core')
      const current = getSession(session.sessionId)!
      const { listSession } = await import('../hooks/registry')
      expect(listSession(current.id).map((h) => [h.event, h.source.kind])).toEqual([
        ['PreToolUse', 'project'],
        ['PreToolUse', 'plugin'],
        ['PostToolUse', 'plugin'],
        ['PostToolUseFailure', 'plugin'],
      ])
      await a.next((f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('project commands'))
      async function call(name: string, args: Record<string, unknown>) {
        const response = await app.request('/mcp/' + current.id, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + current.mcpToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: Date.now(),
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        })
        const body = await response.text()
        const json = JSON.parse(body.startsWith(':') ? body.split('data: ')[1]!.trim() : body)
        return json.result
      }
      expect(await call('Grep', { pattern: 'example' })).toMatchObject({ isError: true })
      expect(await call('Read', { file_path: 'restricted.txt' })).toMatchObject({ isError: true })
      expect(a.mcpCalls).toHaveLength(0)
      expect(await call('project_sessions_list', {})).toMatchObject({ isError: true })
      current.registeredResources = [
        { uri: 'test://fixture/example', rawUri: 'test://fixture/example', name: 'example', serverId: 'fixture' },
      ]
      const resource = await app.request('/mcp/' + current.id, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + current.mcpToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'r',
          method: 'resources/read',
          params: { uri: 'test://fixture/example' },
        }),
      })
      expect((await resource.json()).error.message).toContain('blocked by the hook')
      expect(a.mcpCalls).toHaveLength(0)
      expect(await call('Read', { file_path: 'sample.txt' })).toMatchObject({
        content: [{ type: 'text', text: 'host ran Read' }],
      })
      a.mcpReply = () => ({ isError: true, content: [{ type: 'text', text: 'unavailable fixture' }] })
      expect(await call('Read', { file_path: 'gone.txt' })).toMatchObject({ isError: true })
      expect(a.mcpCalls.map((c) => c.input.file_path)).toEqual(['sample.txt', 'gone.txt'])
      expect(hookEvents).toEqual([
        'PreToolUse',
        'PreToolUse',
        'PreToolUse',
        'PreToolUse',
        'PostToolUse',
        'PreToolUse',
        'PostToolUseFailure',
      ])
      b.send({ type: 'session:create', token: 'tok-b', cwd, engine: 'codex', protocolVersion: 1 })
      const other = await b.next((f) => f.type === 'session:created')
      expect(listSession(other.sessionId)).toEqual([])
      await Promise.all(replies)
    } finally {
      for (const client of [a, b]) {
        client.send({ type: 'session:end' })
        client.close()
      }
      fs.rmSync(projectSettings, { force: true })
      if (previous) fs.writeFileSync(index, previous)
      else fs.rmSync(index, { force: true })
    }
  }, 30_000)

  it('/compact (typed or the Compact button) compacts the codex thread instead of sending a model turn', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, 'first message', 'k1')
    await client.entry((e) => text(e).startsWith('echo: first message'), 15_000)
    const from = client.frames.length
    // What the Compact button sends: `/compact <hand-off instructions>`.
    const receipt = await say(client, '/compact Summarise HANDOFF-K9 for a fresh agent', 'k2')
    expect(receipt).toMatchObject({ state: 'read' })
    const boundary = await client.entry(
      (e) =>
        e.subtype === 'compact_boundary' &&
        client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= from,
      15_000,
    )
    expect(boundary).toMatchObject({ type: 'system', content: 'Conversation compacted' })
    // The thread was never told the command as text, and nothing answered it.
    const mark = client.frames.length
    await say(client, '/fake-recall HANDOFF-K9', 'k3')
    const recall = await client.entry(
      (e) =>
        e.type === 'assistant' &&
        text(e).startsWith('recall:') &&
        client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= mark,
      15_000,
    )
    expect(text(recall)).toBe('recall: nothing about HANDOFF-K9')
    const echoed = client.frames
      .slice(from)
      .flatMap((f) => (f.type === 'jsonl:entries' ? f.entries : []))
      .some((e: Record<string, any>) => text(e).includes('echo: /compact'))
    expect(echoed).toBe(false)
    client.send({ type: 'session:end' })
    client.close()
  })

  describe('chat commands do what they do in a Claude chat, through app-server', () => {
    const rpcCalls = (method: string) =>
      fs
        .readFileSync(path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, any>)
        .filter((record) => record.method === method)
    const after = (client: Client, from: number) => (e: Record<string, any>) =>
      client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= from

    it('/clear starts a new thread in the same chat; /resume lists and returns to the one left', async () => {
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      await say(client, 'remember CLEAR-A7', 'c1')
      await client.entry((e) => text(e).startsWith('echo: remember CLEAR-A7'), 15_000)
      const { getSession } = await import('./session-core')
      const { codexBinding } = await import('./session-codex')
      const session = getSession(created.sessionId)!
      const first = codexBinding(session)!.agent.conversationId()!
      const starts = rpcCalls('thread/start').length
      const turns = rpcCalls('turn/start').length

      let from = client.frames.length
      expect(await say(client, '/clear', 'c2')).toMatchObject({ state: 'read' })
      const second = codexBinding(session)!.agent.conversationId()!
      expect(second).not.toBe(first)
      expect(rpcCalls('thread/start')).toHaveLength(starts + 1)
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId === second, 10_000, from)
      await client.next((f) => f.type === 'jsonl:status' && f.compacted === true, 10_000, from)

      from = client.frames.length
      await say(client, '/fake-recall CLEAR-A7', 'c3')
      const forgotten = await client.entry((e) => e.type === 'assistant' && after(client, from)(e), 15_000)
      expect(text(forgotten)).toBe('recall: nothing about CLEAR-A7')
      expect(forgotten.sessionId).toBe(second)

      // Without an id: the chat's own saved conversations, newest first, no model turn.
      const listed = await say(client, '/resume', 'c4')
      await vi.waitFor(() =>
        expect(client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'c4')).toMatchObject({
          state: 'read',
          committed: true,
        }),
      )
      const panel = client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'c4')!.localResponse
      expect(listed.id).toBe('c4')
      expect(panel).toContain(`/resume ${first}`)
      expect(panel).toContain('remember CLEAR-A7')
      expect(panel).not.toContain(`/resume ${second}`)

      from = client.frames.length
      expect(await say(client, `/resume ${first}`, 'c5')).toMatchObject({ state: 'read' })
      expect(codexBinding(session)!.agent.conversationId()).toBe(first)
      expect(rpcCalls('thread/resume').at(-1)).toBeTruthy()
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId === first, 10_000, from)
      await say(client, '/fake-recall CLEAR-A7', 'c6')
      const recalled = await client.entry(
        (e) => e.type === 'assistant' && text(e).startsWith('recall: remember CLEAR-A7') && after(client, from)(e),
        15_000,
      )
      expect(recalled.sessionId).toBe(first)
      expect(rpcCalls('turn/start')).toHaveLength(turns + 2)

      // An id that is not one of this chat's conversations is refused, nothing changes.
      await say(client, '/resume 11111111-2222-4333-8444-555555555555', 'c7')
      await vi.waitFor(() =>
        expect(
          client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'c7')?.localResponse,
        ).toContain('not one of the conversations of this chat'),
      )
      expect(codexBinding(session)!.agent.conversationId()).toBe(first)
      client.send({ type: 'session:end' })
      client.close()
    }, 60_000)

    it('/plan switches the chat to Plan mode; with a request, sends it in Plan mode', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const turns = rpcCalls('turn/start').length
      let from = client.frames.length
      expect(await say(client, '/plan', 'p1')).toMatchObject({ state: 'read' })
      expect(await client.next((f) => f.type === 'session:codex-collaboration', 10_000, from)).toMatchObject({
        codexCollaboration: { selected: 'plan' },
      })
      expect(rpcCalls('turn/start')).toHaveLength(turns)

      from = client.frames.length
      expect(await say(client, '/plan design PLAN-Q2', 'p2')).toMatchObject({ state: 'read' })
      const answer = await client.entry(
        (e) => e.type === 'assistant' && text(e).startsWith('echo: design PLAN-Q2') && after(client, from)(e),
        15_000,
      )
      expect(answer).toBeTruthy()
      expect(rpcCalls('turn/start').at(-1)!.collaborationMode).toMatchObject({ mode: 'plan' })
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    it('/branch continues on a fork with the same history; the original stays resumable', async () => {
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      await say(client, 'remember BRANCH-B4', 'b1')
      await client.entry((e) => text(e).startsWith('echo: remember BRANCH-B4'), 15_000)
      const { getSession } = await import('./session-core')
      const { codexBinding } = await import('./session-codex')
      const session = getSession(created.sessionId)!
      const original = codexBinding(session)!.agent.conversationId()!
      const turns = rpcCalls('turn/start').length
      const from = client.frames.length
      expect(await say(client, '/branch', 'b2')).toMatchObject({ state: 'read' })
      const fork = codexBinding(session)!.agent.conversationId()!
      expect(fork).not.toBe(original)
      expect(rpcCalls('thread/fork')).not.toHaveLength(0)
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId === fork, 10_000, from)
      // The view keeps the history: the branch transcript starts with it.
      const branched = fs.readFileSync(codexBinding(session)!.transcriptPath, 'utf8')
      expect(branched).toContain('remember BRANCH-B4')
      expect(branched).not.toContain(`"sessionId":"${original}"`)
      await say(client, '/fake-recall BRANCH-B4', 'b3')
      const recalled = await client.entry(
        (e) => e.type === 'assistant' && text(e).startsWith('recall: remember BRANCH-B4') && e.sessionId === fork,
        15_000,
      )
      expect(recalled).toBeTruthy()
      await say(client, '/resume', 'b4')
      await vi.waitFor(() =>
        expect(
          client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'b4')?.localResponse,
        ).toContain(`/resume ${original}`),
      )
      client.send({ type: 'session:end' })
      client.close()
    }, 60_000)

    it('/hooks lists the chat hooks; /goal, /memory and /plugin say why they are off, without a model turn', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const turns = rpcCalls('turn/start').length
      const answers: Record<string, string> = {}
      for (const name of ['hooks', 'goal', 'memory', 'plugin']) {
        await say(client, `/${name}`, `x-${name}`)
        await vi.waitFor(() => {
          const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === `x-${name}`)
          expect(receipt).toMatchObject({ state: 'read', committed: true })
          answers[name] = receipt!.localResponse
        })
      }
      expect(answers.hooks).toContain('Customize → Hooks')
      expect(answers.goal).toContain('goals turned off')
      expect(answers.memory).toContain('memories turned off')
      expect(answers.plugin).toContain('Customize → Plugins')
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    it('/branch answers in place before the first turn and when codex refuses it, leaving the chat free', async () => {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_FORK_FAIL: 'no rollout found for thread id x' }))
      const client = await Client.open(port)
      try {
        await createChat(client, { engine: 'codex' })
        const committed = async (id: string) => {
          let answer = ''
          await vi.waitFor(() => {
            const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === id)
            expect(receipt).toMatchObject({ state: 'read', committed: true })
            answer = receipt!.localResponse
          })
          return answer
        }
        const forks = rpcCalls('thread/fork').length
        await say(client, '/branch', 'b-empty')
        // codex has no saved thread to copy before its first turn.
        expect(await committed('b-empty')).toBe('This chat has no ChatGPT conversation yet: send a message first.')
        expect(rpcCalls('thread/fork')).toHaveLength(forks)
        await say(client, 'first message', 'b-turn')
        await client.entry((e) => text(e).startsWith('echo: first message'))
        await say(client, '/branch', 'b-refused')
        // codex refuses the copy: the failure is the command's answer.
        expect(await committed('b-refused')).toContain('no rollout found for thread id x')
      } finally {
        client.send({ type: 'session:end' })
        client.close()
        await runtimeMod.codexRuntime().close()
        runtimeMod.setCodexRuntimeForTests(newRuntime())
      }
    }, 30_000)

    it("runs the chat's UserPromptSubmit, PreCompact and PostCompact hooks from Bridge's own facts", async () => {
      const dispatcher = await import('../hooks/dispatcher')
      const { registerSessionHooks } = await import('../hooks/registry')
      const calls: Record<string, any>[] = []
      const answers: Record<string, Record<string, unknown>> = {}
      const spy = vi.spyOn(dispatcher, 'dispatchHook').mockImplementation(async (_session, _hook, payload) => {
        calls.push(payload)
        return {
          stdout: '',
          stderr: '',
          exitCode: 0,
          outcome: 'success' as const,
          durationMs: 1,
          ...answers[String(payload.hook_event_name)],
        }
      })
      const client = await Client.open(port)
      try {
        const created = await createChat(client, { engine: 'codex' })
        const registered = registerSessionHooks(
          created.sessionId,
          {
            UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'prompt-check' }] }],
            PreCompact: [{ hooks: [{ type: 'command', command: 'before' }] }],
            PostCompact: [{ hooks: [{ type: 'command', command: 'after' }] }],
          },
          { kind: 'user', client: true },
        )
        for (const hook of registered.values()) hook.bridgeHook = true
        const turns = rpcCalls('turn/start').length
        answers.UserPromptSubmit = {
          stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'HOOK-CTX-7' } }),
        }
        await say(client, 'with hook context', 'h1')
        const echoed = await client.entry((e) => text(e).startsWith('echo:') && text(e).includes('with hook context'))
        // The model got the hook's context with the prompt.
        expect(text(echoed)).toContain('HOOK-CTX-7')
        expect(calls[0]).toMatchObject({ hook_event_name: 'UserPromptSubmit', prompt: 'with hook context' })

        answers.UserPromptSubmit = { exitCode: 2, stderr: 'NO-SEND-3' }
        await say(client, 'blocked prompt', 'h2')
        await vi.waitFor(() => {
          const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'h2')
          expect(receipt).toMatchObject({ state: 'read', committed: true })
          expect(receipt!.localResponse).toContain('NO-SEND-3')
        })
        expect(rpcCalls('turn/start')).toHaveLength(turns + 1)

        await say(client, '/compact', 'h3')
        await vi.waitFor(() =>
          expect(
            calls.filter((c) => c.hook_event_name !== 'UserPromptSubmit').map((c) => [c.hook_event_name, c.trigger]),
          ).toEqual([
            ['PreCompact', 'manual'],
            ['PostCompact', 'manual'],
          ]),
        )
      } finally {
        spy.mockRestore()
        client.send({ type: 'session:end' })
        client.close()
      }
    }, 30_000)

    it('/model names the model and switches the next turn as the model selector does, without a model turn', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const turns = rpcCalls('turn/start').length
      const answer = async (text: string, id: string) => {
        await say(client, text, id)
        let reply = ''
        await vi.waitFor(() => {
          const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === id)
          expect(receipt).toMatchObject({ state: 'read', committed: true })
          reply = receipt!.localResponse
        })
        return reply
      }
      expect(await answer('/model', 'm-show')).toContain(
        'Model: gpt-fake. Send /model <id> to change it: gpt-fake, gpt-fake-mini',
      )
      expect(await answer('/model gpt-nope', 'm-bad')).toContain('gpt-nope is not a ChatGPT model of this server')
      const from = client.frames.length
      expect(await answer('/model gpt-fake-mini', 'm-set')).toBe('Model: gpt-fake-mini from the next turn.')
      expect(await client.next((f) => f.type === 'session:model-changed', 5_000, from)).toMatchObject({
        model: 'gpt-fake-mini',
        inPlace: true,
      })
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      await say(client, 'after typed model', 'm-turn')
      await client.entry((e) => text(e).startsWith('echo: after typed model [model=gpt-fake-mini'))
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    const planCard = (client: Client, from: number) =>
      client.next((f) => f.type === 'elicitation:request' && f.toolName === 'ExitPlanMode', 15_000, from)

    it('shows a proposed plan on the plan card; approving leaves Plan and implements it', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const from = client.frames.length
      await say(client, '/plan design PLAN-R1', 'a1')
      const card = await planCard(client, from)
      expect(card.message).toContain('1. design PLAN-R1')
      const mark = client.frames.length
      client.send({ type: 'elicitation:response', requestId: card.requestId, action: 'accept', content: {} })
      expect(
        await client.next(
          (f) => f.type === 'session:codex-collaboration' && f.codexCollaboration.selected === 'default',
          10_000,
          mark,
        ),
      ).toBeTruthy()
      await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: Implement the plan.'), 15_000)
      expect(rpcCalls('turn/start').at(-1)!.collaborationMode).toMatchObject({ mode: 'default' })
      await client.next((f) => f.type === 'elicitation:resolved' && f.requestId === card.requestId, 10_000, mark)
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    it('a mode picked while the plan waits approves it; a message sent instead withdraws the card', async () => {
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      let from = client.frames.length
      await say(client, '/plan first PLAN-S1', 's1')
      let card = await planCard(client, from)
      let mark = client.frames.length
      client.send({ type: 'session:codex-collaboration', sessionId: created.sessionId, mode: 'default' })
      await client.next((f) => f.type === 'elicitation:resolved' && f.requestId === card.requestId, 10_000, mark)
      await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: Implement the plan.'), 15_000)
      expect(rpcCalls('turn/start').at(-1)!.collaborationMode).toMatchObject({ mode: 'default' })

      from = client.frames.length
      await say(client, '/plan second PLAN-S2', 's2')
      card = await planCard(client, from)
      mark = client.frames.length
      const turns = rpcCalls('turn/start').length
      await say(client, 'change step 1 instead', 's3')
      await client.next((f) => f.type === 'elicitation:resolved' && f.requestId === card.requestId, 10_000, mark)
      await client.entry(
        (e) => e.type === 'assistant' && text(e).startsWith('echo: change step 1 instead') && after(client, mark)(e),
        15_000,
      )
      // The answer went to the thread as a message, still in Plan; nothing was implemented.
      expect(rpcCalls('turn/start')).toHaveLength(turns + 1)
      expect(rpcCalls('turn/start').at(-1)!.collaborationMode).toMatchObject({ mode: 'plan' })
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    it('rejecting the plan stays in Plan mode and starts no turn', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const from = client.frames.length
      await say(client, '/plan only PLAN-T1', 't1')
      const card = await planCard(client, from)
      const turns = rpcCalls('turn/start').length
      const mark = client.frames.length
      client.send({ type: 'elicitation:response', requestId: card.requestId, action: 'deny' })
      await client.next((f) => f.type === 'elicitation:resolved' && f.requestId === card.requestId, 10_000, mark)
      await new Promise((r) => setTimeout(r, 300))
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      const { getSession } = await import('./session-core')
      const { codexBinding } = await import('./session-codex')
      const created = client.frames.find((f) => f.type === 'session:created')!
      expect(codexBinding(getSession(created.sessionId)!)!.agent.collaboration.selected).toBe('plan')
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)
  })

  it.each([false, true])(
    'shows /status before the first Codex turn with rounded mtimes (sibling=%s)',
    async (sibling) => {
      const client = await Client.open(port)
      // Some filesystems round mtimes to before the WS admission. Preserve that
      // timestamp on the immediate local status record, without another turn.
      const realAppend = fs.appendFileSync
      const append = vi.spyOn(fs, 'appendFileSync').mockImplementation((file, data, options) => {
        realAppend(file, data, options)
        if (typeof file === 'string' && String(data).includes('ChatGPT status ·')) fs.utimesSync(file, 1, 1)
      })
      try {
        const created = await createChat(client, { engine: 'codex' })
        const { getSession } = await import('./session-core')
        const active = getSession(created.sessionId)!
        if (sibling) {
          const { computeProjectSlug } = await import('../conversation/native-paths')
          const directory = path.join(state.home, '.claude', 'projects', computeProjectSlug(active.settingsDir))
          fs.mkdirSync(directory, { recursive: true })
          // A newer sibling must never become this thread's initial transcript.
          const other = path.join(directory, '11111111-2222-4333-8444-555555555555.jsonl')
          fs.writeFileSync(
            other,
            JSON.stringify({ type: 'system', uuid: 'other-thread', content: 'different chat' }) + '\n',
          )
          fs.utimesSync(other, Date.now() / 1000 + 10, Date.now() / 1000 + 10)
        }

        const rpc = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
        const starts = () =>
          fs
            .readFileSync(rpc, 'utf8')
            .split('\n')
            .filter((line) => line.includes('"method":"turn/start"')).length
        const before = starts()
        expect(await say(client, '/status', 'status-command')).toMatchObject({ state: 'read' })
        await client.entry(
          (e) => e.type === 'system' && String(e.content).includes('model: gpt-fake · next-turn effort: medium'),
        )
        expect(starts()).toBe(before)
        // The chat answers the command in place and is free again: no turn waits.
        const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'status-command')
        expect(receipt).toMatchObject({ state: 'read', committed: true })
        expect(receipt!.localResponse).toContain('model: gpt-fake · next-turn effort: medium')
        const statusTranscript = active.jsonlWatcher!.getFilePath()
        expect(statusTranscript).toBeTruthy()
        await say(client, 'describe /status', 'ordinary-text')
        await client.entry((e) => text(e).startsWith('echo: describe /status'))
        const { compactionScanner } = await import('./compaction-scanner')
        await compactionScanner.sweep()
        expect(active.jsonlWatcher!.getFilePath()).toBe(statusTranscript)
        expect(client.entries().some((entry) => entry.uuid === 'other-thread')).toBe(false)
        expect(starts()).toBe(before + 1)
      } finally {
        append.mockRestore()
        client.send({ type: 'session:end' })
        client.close()
      }
    },
  )

  it('switches model and effort for the next turn, interrupts, and explains failures', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    expect(await client.next((f) => f.type === 'session:model-changed')).toMatchObject({
      model: 'gpt-fake-mini',
      inPlace: true,
    })
    client.send({ type: 'session:change-effort', effort: 'max' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'max')
    await say(client, 'after switch', 's1')
    const switched = await client.entry((e) => text(e) === 'echo: after switch [model=gpt-fake-mini effort=max]')
    // The reply is labelled with the model that produced it, not the chat's first one.
    expect(switched.message.model).toBe('gpt-fake-mini')
    client.send({ type: 'session:change-effort', effort: 'ultra' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'ultra')
    await say(client, 'native level', 's-ultra')
    await client.entry((e) => text(e) === 'echo: native level [model=gpt-fake-mini effort=ultra]')

    // A restricted model picks its listed default when the old effort cannot carry over.
    client.send({ type: 'session:change-model', model: 'gpt-fake' })
    await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake' && f.effort === 'medium')
    const rejectedFrom = client.frames.length
    client.send({ type: 'session:change-effort', effort: 'xhigh' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'medium', 5_000, rejectedFrom)
    await say(client, 'restricted model', 's-restricted')
    await client.entry((e) => text(e) === 'echo: restricted model [model=gpt-fake effort=medium]')
    const restoredFrom = client.frames.length
    client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini', 5_000, restoredFrom)

    // A Claude id cannot move a codex chat to another engine.
    const before = client.frames.length
    client.send({ type: 'session:change-model', model: 'claude-opus-5-5' })
    expect(await client.next((f) => f.type === 'session:model-changed', 5_000, before)).toMatchObject({
      model: 'gpt-fake-mini',
    })

    await say(client, '/fake-slow', 's2')
    await client.next((f) => f.type === 'streaming:entry' && f.entry.message.content[0].text.length > 0)
    client.send({ type: 'session:interrupt' })
    await client.entry((e) => e.type === 'system' && e.interruptedByUser === true)

    await say(client, '/fake-fail stream error: unexpected status 407 Proxy Authentication Required', 's3')
    const failure = await client.entry((e) => e.type === 'system' && e.level === 'error')
    expect(failure.content).toContain('corporate proxy requires authentication')
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('gates the chat until an administrator signs in with the device code', async () => {
    const runtime = runtimeMod.codexRuntime()
    await runtime.logout()
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    const receipt = await say(client, 'are you there?', 'gate-1')
    expect(receipt).toMatchObject({ state: 'uncertain' })
    expect(receipt.warning).toContain('not signed in')
    expect(await client.next((f) => f.type === 'codex:auth')).toMatchObject({ loggedIn: false })

    const dismissedFrom = client.frames.length
    client.send({ type: 'session:submission-action', id: 'gate-1', action: 'dismiss' })
    expect(
      await client.next((f) => f.type === 'session:submission' && f.id === 'gate-1', 2_000, dismissedFrom),
    ).toMatchObject({ state: 'cancelled', committed: true })

    const status0 = await (await app.request('/api/dashboard/codex/account?force=true')).json()
    expect(status0).toMatchObject({ loggedIn: false, pendingLogin: null })
    const login = await (await app.request('/api/dashboard/codex/login', { method: 'POST' })).json()
    expect(login).toMatchObject({ verificationUrl: 'https://auth.example.test/codex/device', userCode: 'FAKE-1234' })
    await vi.waitFor(
      async () => {
        const s = await (await app.request('/api/dashboard/codex/account')).json()
        expect(s).toMatchObject({ loggedIn: true, email: 'fake@example.test', pendingLogin: null })
      },
      { timeout: 5_000, interval: 50 },
    )
    expect(await say(client, 'now?', 'gate-2')).toMatchObject({ state: 'read' })
    await client.entry((e) => text(e).startsWith('echo: now?'))
    const conversationId = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, conversationId })
    expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ reattached: true })
    expect(await again.next((f) => f.type === 'session:submission' && f.id === 'gate-1')).toMatchObject({
      state: 'cancelled',
      committed: true,
    })
    const repeatedFrom = again.frames.length
    again.send({ type: 'session:submitText', data: 'must not submit this duplicate', submissionId: 'gate-1' })
    const repeatedDismissal = await again.next(
      (f) => f.type === 'session:submission' && f.id === 'gate-1',
      2_000,
      repeatedFrom,
    )
    expect(repeatedDismissal).toMatchObject({ state: 'cancelled', committed: true })
    expect(repeatedDismissal).not.toHaveProperty('text')
    expect(repeatedDismissal).not.toHaveProperty('context')
    // A subsequent native turn proves the duplicate was not delivered ahead of it.
    expect(await say(again, 'after reconnect', 'gate-3')).toMatchObject({ state: 'read' })
    await again.entry((e) => text(e).startsWith('echo: after reconnect'))
    expect(again.entries().some((entry) => text(entry).includes('must not submit'))).toBe(false)
    again.send({ type: 'session:end' })
    again.close()
    client.close()
  }, 30_000)

  it.each(['session first', 'app-server first'] as const)(
    'resumes a codex chat after the app-server and the session are gone (%s)',
    async (order) => {
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      await say(client, 'remember 42', 'r1')
      const first = await client.entry((e) => text(e).startsWith('echo: remember 42'))
      const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
      const notices: Array<Record<string, any>> = []
      if (order === 'app-server first') {
        // Force the other legal order without sleeps: the still-live binding
        // reports the exit and successful recovery before the session ends.
        await runtimeMod.codexRuntime().close()
        notices.push(
          await client.entry(
            (e) =>
              e.type === 'system' &&
              e.content === 'The ChatGPT app-server stopped. Restarting it and resuming this conversation…',
          ),
        )
        notices.push(
          await client.entry(
            (e) =>
              e.type === 'system' &&
              e.content ===
                'Resumed the conversation on a restarted ChatGPT app-server. A reply that was in progress was cut off; send the message again if it is missing.',
          ),
        )
        expect(notices.map((e) => e.parentUuid)).toEqual([first.uuid, notices[0]!.uuid])
        expect(notices.every((e) => e.level === 'warning' && !e.message)).toBe(true)
      }
      await client.end(created.sessionId)
      client.close()
      // Process restart: the shared app-server goes away, a new runtime starts it again.
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime())

      const again = await Client.open(port)
      // No engine hint: the transcript decides.
      again.send({
        type: 'session:resume',
        token: 'tok-a',
        conversationId: conv,
        protocolVersion: 1,
        cwd: '/work/project',
      })
      expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ engine: 'codex' })
      await again.entry((e) => e.uuid === first.uuid) // history replayed
      for (const notice of notices) {
        expect(await again.entry((e) => e.uuid === notice.uuid)).toMatchObject(notice)
      }
      const history = await again.next((f) => f.type === 'session:output' && String(f.data).includes('Recent messages'))
      expect(history.data).toContain('remember 42')
      expect(history.data).toContain('echo: remember 42')
      await say(again, 'still there?', 'r2')
      const next = await again.entry((e) => text(e).startsWith('echo: still there?'))
      expect(next.sessionId).toBe(conv)
      const user = await again.entry((e) => e.type === 'user' && text(e) === 'still there?')
      // A visible system notice is a chain node, not a model turn. Preserve the
      // exact chain through both notices instead of assuming a direct parent.
      expect(user.parentUuid).toBe(notices.at(-1)?.uuid ?? first.uuid)
      expect(next.parentUuid).toBe(user.uuid)
      again.send({ type: 'session:end' })
      again.close()
    },
    30_000,
  )

  it('moves an open chat to the app-server of a new sign-in at its next message', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    await say(client, 'before the sign-in change', 'si1')
    const first = await client.entry((e) => text(e).startsWith('echo: before the sign-in change'))
    const runtime = runtimeMod.codexRuntime()
    const old = await runtime.host()
    const auth = path.join(state.home, 'codex-home', 'auth.json')
    try {
      // The Codex terminal signs another account in: new chats go to a new app-server.
      const release = await runtime.acquireTerminal()
      fs.writeFileSync(
        auth,
        JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'account-new', access_token: 'fixture' } }),
      )
      await release()
      expect(old.replacedBecause).toBe('account-changed')
      // The open chat continues on the server's current sign-in, not the old one.
      expect(await say(client, 'after the sign-in change', 'si2')).toMatchObject({ state: 'read' })
      const next = await client.entry((e) => text(e).startsWith('echo: after the sign-in change'))
      expect(next.sessionId).toBe(first.sessionId)
      const notice = await client.entry(
        (e) => e.type === 'system' && String(e.content).includes("server's current ChatGPT sign-in"),
      )
      expect(notice.level).toBe('warning')
      expect(old.alive).toBe(false)
      expect(old.threadCount).toBe(0)
      expect(await runtime.host()).not.toBe(old)
    } finally {
      fs.rmSync(auth, { force: true })
      await client.end(created.sessionId)
      client.close()
    }
  }, 30_000)

  it('signs the shared account in from the ChatGPT card while a Codex console is open', async () => {
    // The console's own Login button is this account action: refusing it while
    // the console runs left the card with an error and "Not signed in".
    const working = runtimeMod.codexRuntime()
    const signedOut = new runtimeMod.CodexRuntime({
      home: path.join(state.home, 'codex-home-console'),
      command: { command: process.execPath, args: [FAKE_CODEX] },
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
      extraEnv: { FAKE_CODEX_LOGIN_DELAY_MS: '50' },
    })
    runtimeMod.setCodexRuntimeForTests(signedOut)
    const { codexAccountDriver } = await import('../engine/codex-admin-driver')
    const { codexCardDriver } = await import('../engine/card-drivers')
    try {
      const closeConsole = await signedOut.acquireTerminal()
      try {
        expect(await codexCardDriver.account(true)).toMatchObject({ loggedIn: false, error: null })
        expect(await codexAccountDriver.login()).toMatchObject({ userCode: 'FAKE-1234' })
        await vi.waitFor(
          async () => expect(await codexCardDriver.account(true)).toMatchObject({ loggedIn: true, error: null }),
          { timeout: 10_000 },
        )
      } finally {
        await closeConsole()
      }
      expect(await codexCardDriver.account(true)).toMatchObject({ loggedIn: true, error: null })
    } finally {
      await signedOut.close()
      runtimeMod.setCodexRuntimeForTests(working)
    }
  }, 30_000)

  it('lets an idle ChatGPT chat sleep instead of ending it, and wakes it with the next message', async () => {
    const { sweepIdleSessions } = await import('./session-hibernation')
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex', basePrompt: 'Standing rule BP-SLEEP-3301: answer tersely.' })
    await say(client, 'before sleep', 'z1')
    const first = await client.entry((e) => text(e).startsWith('echo: before sleep'))
    const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId

    // An hour later: the sweep puts the chat to sleep; the client is told it
    // sleeps, not that the session ended (which made it resume at once).
    const mark = client.frames.length
    const config = { idleMs: 15 * 60_000, maxAwake: 0, wakeConcurrency: 2, evictIdleMs: 60_000 }
    expect(sweepIdleSessions(Date.now() + 60 * 60_000, config)).toBeGreaterThanOrEqual(1)
    await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 15_000, mark)

    await say(client, '/fake-recall BP-SLEEP-3301', 'z2')
    const recall = await client.entry(
      (e) =>
        e.type === 'assistant' &&
        text(e).startsWith('recall:') &&
        client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= mark,
      15_000,
    )
    // Same thread, the chat's standing instructions still there.
    expect(recall.sessionId).toBe(conv)
    expect(text(recall)).toContain('Standing rule BP-SLEEP-3301')
    const after = client.frames.slice(mark)
    expect(after.some((f) => f.type === 'session:activity' && f.hibernation === 'awake')).toBe(true)
    expect(after.some((f) => f.type === 'session:exit')).toBe(false)
    const user = await client.entry((e) => e.type === 'user' && text(e) === '/fake-recall BP-SLEEP-3301')
    expect(user.parentUuid).toBe(first.uuid)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('keeps a ChatGPT chat awake while its turn runs', async () => {
    const { sweepIdleSessions } = await import('./session-hibernation')
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, '/fake-slow', 'w1')
    await client.next((f) => f.type === 'session:activity' && f.isWorking === true, 15_000)
    const mark = client.frames.length
    const config = { idleMs: 15 * 60_000, maxAwake: 0, wakeConcurrency: 2, evictIdleMs: 60_000 }
    sweepIdleSessions(Date.now() + 60 * 60_000, config)
    await new Promise((r) => setTimeout(r, 300))
    expect(client.frames.slice(mark).some((f) => f.type === 'session:activity' && f.hibernation === 'asleep')).toBe(
      false,
    )
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('resumes a codex chat on the model and effort chosen after its last turn', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    expect(created.codexCollaboration).toEqual({ selected: 'default', available: ['default', 'plan'] })
    await say(client, 'first turn', 'k1')
    await client.entry((e) => text(e).startsWith('echo: first turn [model=gpt-fake effort=medium]'))
    const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    // Chosen in the chat, no turn afterwards: codex's rollout does not know it yet.
    client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini')
    client.send({ type: 'session:change-effort', effort: 'low' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'low')
    client.send({ type: 'session:codex-collaboration', sessionId: created.sessionId, mode: 'plan' })
    await client.next((f) => f.type === 'session:codex-collaboration' && f.codexCollaboration.selected === 'plan')
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime())

    const again = await Client.open(port)
    again.send({
      type: 'session:resume',
      token: 'tok-a',
      conversationId: conv,
      protocolVersion: 1,
      cwd: '/work/project',
    })
    const resumed = await again.next((f) => f.type === 'session:created')
    expect(resumed).toMatchObject({
      codexCollaboration: { selected: 'plan', available: ['default', 'plan'] },
      engine: 'codex',
      model: 'gpt-fake-mini',
      effort: 'low',
    })
    await say(again, 'after restart', 'k2')
    await again.entry((e) => text(e) === 'echo: after restart [model=gpt-fake-mini effort=low]')
    const first = await again.entry((e) => e.subtype === 'codex_turn_request' && e.requestedEffort === 'low')
    again.send({ type: 'session:change-effort', effort: 'xhigh' })
    await again.next((f) => f.type === 'session:model-changed' && f.effort === 'xhigh')
    again.send({ type: 'session:codex-collaboration', sessionId: resumed.sessionId, mode: 'default' })
    await again.next((f) => f.type === 'session:codex-collaboration' && f.codexCollaboration.selected === 'default')
    // The Plan turn proposed a plan: picking Default approved it, and the
    // approval ran codex's own implementation turn.
    await again.entry((e) => text(e) === 'echo: Implement the plan. [model=gpt-fake-mini effort=xhigh]')
    await say(again, 'next turn', 'k3')
    const second = await again.entry((e) => e.subtype === 'codex_turn_request' && e.requestedEffort === 'xhigh')
    expect(second.turnId).not.toBe(first.turnId)
    await again.entry((e) => text(e) === 'echo: next turn [model=gpt-fake-mini effort=xhigh]')
    const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const requests = fs
      .readFileSync(rpcFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(
      requests
        .filter((r) => r.method === 'turn/start')
        .slice(-3)
        .map((r) => r.effort),
    ).toEqual([first.requestedEffort, second.requestedEffort, second.requestedEffort])
    const defaultMode = {
      mode: 'default',
      settings: { model: 'gpt-fake-mini', reasoning_effort: 'xhigh', developer_instructions: null },
    }
    expect(
      requests
        .filter((r) => r.method === 'turn/start')
        .slice(-3)
        .map((r) => r.collaborationMode),
    ).toEqual([
      { mode: 'plan', settings: { model: 'gpt-fake-mini', reasoning_effort: 'low', developer_instructions: null } },
      defaultMode,
      defaultMode,
    ])
    again.send({ type: 'session:end' })
    again.close()
  }, 30_000)

  it('brings a base prompt saved after the first turn and the exact model to the resumed thread, once', async () => {
    // Owner's case: the thread ran turns before the prompt was saved; after a
    // restart codex resumes it, and resume instructions never reach its context.
    // Answers already given (a resumed chat replays them) are not the new one.
    const answered = new Set<string>()
    const recall = async (c: Client, word: string, id: string) => {
      await say(c, `/fake-recall ${word}`, id)
      const hit = await c.entry((e) => e.type === 'assistant' && text(e).startsWith('recall:') && !answered.has(e.uuid))
      answered.add(hit.uuid)
      return text(hit)
    }
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    expect(await recall(client, 'BP-RES-7310', 'p1')).toBe('recall: nothing about BP-RES-7310')
    // The model line arrives with the first turn (the start named no model).
    expect(await recall(client, 'runs on the model', 'p1m')).toContain('`gpt-fake`')
    const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime())

    const again = await Client.open(port)
    again.send({
      type: 'session:resume',
      token: 'tok-a',
      conversationId: conv,
      protocolVersion: 1,
      cwd: '/work/project',
      basePrompt: 'Saved later BP-RES-7310: reply in Russian.',
    })
    expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ engine: 'codex' })
    const seen = await recall(again, 'BP-RES-7310', 'p2')
    expect(seen.split('Saved later BP-RES-7310')).toHaveLength(2)
    // The chat shows the message, not the context sent in front of it.
    const bubble = await again.entry((e) => e.type === 'user' && text(e).includes('/fake-recall BP-RES-7310'))
    expect(text(bubble)).toBe('/fake-recall BP-RES-7310')
    // Delivered once: the next turns do not repeat it.
    expect((await recall(again, 'BP-RES-7310', 'p3')).split('Saved later BP-RES-7310')).toHaveLength(2)

    // A model and effort switch updates the model line once, without the prompt again.
    again.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    await again.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini')
    again.send({ type: 'session:change-effort', effort: 'low' })
    await again.next((f) => f.type === 'session:model-changed' && f.effort === 'low')
    const lines = await recall(again, 'runs on the model', 'p4')
    expect(lines).toContain('This chat runs on the model `gpt-fake-mini` with reasoning effort `low`.')
    expect(lines.split('`gpt-fake-mini`')).toHaveLength(2)
    expect((await recall(again, 'BP-RES-7310', 'p5')).split('Saved later BP-RES-7310')).toHaveLength(2)
    expect((await recall(again, 'gpt-fake-mini', 'p6')).split('runs on the model `gpt-fake-mini`')).toHaveLength(2)
    again.send({ type: 'session:end' })
    again.close()
  }, 40_000)

  it("gives a ChatGPT chat the user's synced CLAUDE.md and the project's AGENTS.md, also after resume", async () => {
    // Owner 20.11: a resumed GPT chat did not know CLAUDE.md / AGENTS.md. A
    // Claude session reads them from its session CLAUDE.md; codex never did.
    const hash = (s: string) => require('node:crypto').createHash('sha256').update(s).digest('hex').slice(0, 16)
    const sync = path.join(state.home, 'data', 'bridge-sync')
    const userDir = path.join(sync, 'users', hash('tok-a'))
    const projDir = path.join(sync, 'projects', hash('tok-a'), hash('/work/project'))
    fs.mkdirSync(userDir, { recursive: true })
    fs.mkdirSync(projDir, { recursive: true })
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'User rule UCM-4410: sign every answer.\n')
    fs.writeFileSync(path.join(projDir, 'AGENTS.md'), 'Project rule PAG-4411: run tests first.\n')
    const answered = new Set<string>()
    const recall = async (c: Client, word: string, id: string) => {
      await say(c, `/fake-recall ${word}`, id)
      const hit = await c.entry((e) => e.type === 'assistant' && text(e).startsWith('recall:') && !answered.has(e.uuid))
      answered.add(hit.uuid)
      return text(hit)
    }
    try {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      expect(await recall(client, 'UCM-4410', 's1')).toContain('User rule UCM-4410')
      expect(await recall(client, 'PAG-4411', 's2')).toContain('Project rule PAG-4411')
      const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
      client.send({ type: 'session:end' })
      client.close()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime())

      // Edited while the chat was closed: the resumed thread learns the new text once.
      fs.writeFileSync(path.join(projDir, 'AGENTS.md'), 'Project rule PAG-5512: lint before commit.\n')
      const again = await Client.open(port)
      again.send({
        type: 'session:resume',
        token: 'tok-a',
        conversationId: conv,
        protocolVersion: 1,
        cwd: '/work/project',
      })
      expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ engine: 'codex' })
      expect((await recall(again, 'PAG-5512', 's3')).split('Project rule PAG-5512')).toHaveLength(2)
      expect(await recall(again, 'UCM-4410', 's4')).toContain('User rule UCM-4410')
      expect((await recall(again, 'PAG-5512', 's5')).split('Project rule PAG-5512')).toHaveLength(2)
      again.send({ type: 'session:end' })
      again.close()
    } finally {
      fs.rmSync(path.join(sync, 'users'), { recursive: true, force: true })
      fs.rmSync(path.join(sync, 'projects'), { recursive: true, force: true })
    }
  }, 40_000)

  it('continues a chat that never ran a turn on a new thread after a restart, with its choice', async () => {
    // codex 0.160.1 writes a rollout only with the first turn (acceptance
    // 2026-11-12: such a chat came back as "Conversation not found").
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_ROLLOUT_ON_TURN: '1' }))
    const { codexTranscriptPath } = await import('./session-codex')
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini')
    client.send({ type: 'session:change-effort', effort: 'low' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'low')
    const settingsDir = created.settingsDir as string
    const choice = fs.readdirSync(settingsDir).find((f) => f.startsWith('codex-choice-'))!
    const threadId = choice.slice('codex-choice-'.length, -'.json'.length)
    // The chat's transcript holds only a notice (e.g. a blocked first message).
    const transcript = codexTranscriptPath(settingsDir, threadId)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const notice = { type: 'system', uuid: 'n1', parentUuid: null, timestamp: new Date().toISOString() }
    fs.writeFileSync(
      transcript,
      JSON.stringify({ ...notice, sessionId: threadId, engine: 'codex', content: 'x' }) + '\n',
    )
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_ROLLOUT_ON_TURN: '1' }))

    const again = await Client.open(port)
    again.send({
      type: 'session:resume',
      noSpawnOnNotFound: true,
      token: 'tok-a',
      conversationId: threadId,
      protocolVersion: 1,
      cwd: '/work/project',
    })
    const resumed = await again.next(
      (f) => f.type === 'session:created' || f.type === 'session:resume-not-found' || f.type === 'session:error',
    )
    expect(resumed).toMatchObject({ type: 'session:created', engine: 'codex', model: 'gpt-fake-mini', effort: 'low' })
    expect(resumed.resumeNotFound).toBeUndefined()
    // Nothing to replay; the new thread's id reaches the client with its transcript.
    await again.next((f) => f.type === 'jsonl:status' && f.replayComplete === true)
    await say(again, 'first turn', 'k1')
    await again.entry((e) => text(e) === 'echo: first turn [model=gpt-fake-mini effort=low]')
    const next = (await again.next((f) => f.type === 'session:conversation-id')).conversationId
    expect(next).not.toBe(threadId)
    again.send({ type: 'session:end' })
    again.close()
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime())
  }, 30_000)

  it('refuses a chat whose thread the Codex terminal writes, with a plain reason and no new thread', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    await say(client, 'before the terminal', 'w1')
    const threadId = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_THREAD_WRITER_BUSY: '1' }))
    try {
      const again = await Client.open(port)
      again.send({
        type: 'session:resume',
        noSpawnOnNotFound: true,
        token: 'tok-a',
        conversationId: threadId,
        protocolVersion: 1,
        cwd: '/work/project',
      })
      const answer = await again.next(
        (f) => f.type === 'session:created' || f.type === 'session:resume-not-found' || f.type === 'session:error',
      )
      expect(answer.type).toBe('session:error')
      expect(answer.error).toContain('open in another Codex process')
      expect(answer.error).not.toContain('active writer')
      expect(created.settingsDir).toBeTruthy()
      again.close()
    } finally {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime())
    }
  }, 30_000)

  it('reports a resume failure that is not "no rollout found" instead of starting a new thread', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, 'before the failure', 'r1')
    const threadId = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_RESUME_FAIL: 'fake app-server is busy' }))
    try {
      const again = await Client.open(port)
      again.send({
        type: 'session:resume',
        token: 'tok-a',
        conversationId: threadId,
        protocolVersion: 1,
        cwd: '/work/project',
      })
      const answer = await again.next(
        (f) => f.type === 'session:created' || f.type === 'session:resume-not-found' || f.type === 'session:error',
      )
      expect(answer.type).toBe('session:error')
      expect(answer.error).toContain('fake app-server is busy')
      again.close()
    } finally {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime())
    }
  }, 30_000)
  it('keeps the per-user main agent and serves the GPT model list', async () => {
    const client = await Client.open(port)
    client.send({ type: 'codex:models', token: 'tok-a' })
    const models = await client.next((f) => f.type === 'codex:models')
    expect(models.models.map((m: { id: string }) => m.id)).toEqual(['gpt-fake', 'gpt-fake-mini'])
    expect(models.account).toMatchObject({ loggedIn: true })

    client.send({ type: 'agent:set-default-engine', engine: 'codex' })
    expect(await client.next((f) => f.type === 'agent:preferences' && 'error' in f)).toMatchObject({
      error: expect.stringContaining('Not authenticated'),
    })

    // (A Claude chat would spawn the real CLI; any authenticated socket will do.)
    expect(await createChat(client, { engine: 'codex' })).toMatchObject({ engine: 'codex' })
    const from = client.frames.length
    client.send({ type: 'agent:set-default-engine', engine: 'codex' })
    expect(
      await client.next((f) => f.type === 'agent:preferences' && f.defaultEngine === 'codex', 5_000, from),
    ).toBeTruthy()
    client.send({ type: 'session:end' })
    client.close()

    // The next connection learns the main agent and opens the chat with it.
    const later = await Client.open(port)
    expect(await createChat(later, { engine: 'codex' })).toMatchObject({ engine: 'codex' })
    expect(await later.next((f) => f.type === 'agent:preferences')).toMatchObject({ defaultEngine: 'codex' })
    later.send({ type: 'session:end' })
    later.close()
  }, 30_000)

  it('without a codex binary marks ChatGPT unavailable and refuses the chat with the reason', async () => {
    const working = runtimeMod.codexRuntime()
    runtimeMod.setCodexRuntimeForTests(
      new runtimeMod.CodexRuntime({
        home: path.join(state.home, 'codex-home-missing'),
        command: { command: path.join(state.home, 'no-such-codex'), args: [] },
        env: { PATH: process.env.PATH ?? '' },
      }),
    )
    try {
      const client = await Client.open(port)
      client.send({ type: 'codex:models', token: 'tok-a' })
      expect(await client.next((f) => f.type === 'codex:models')).toMatchObject({
        models: [],
        unavailable: 'codex is not installed on this Bridge server',
      })
      expect(await createChat(client, { engine: 'codex' })).toMatchObject({
        type: 'session:error',
        error: expect.stringContaining('ChatGPT is unavailable: codex is not installed on this Bridge server'),
      })
      client.close()
    } finally {
      runtimeMod.setCodexRuntimeForTests(working)
    }
  }, 30_000)

  it('reports the codex version Bridge runs and the image pin on the status page', async () => {
    const runtime = runtimeMod.codexRuntime()
    expect(await runtimeMod.codexStatus(() => runtime, { BRIDGE_CODEX_VERSION: '0.160.1' })).toEqual({
      available: true,
      version: '0.160.1-fake',
      reason: null,
      pinned: '0.160.1',
      observedAt: expect.any(String),
    })
  }, 30_000)
})

// The selector disables an engine the server is not signed in to; sign-in and
// sign-out reach open sockets live.
describe('engine sign-in in the model selector', () => {
  const prefs = (client: Client, pred: (f: Frame) => boolean, from: number) =>
    client.next((f) => f.type === 'agent:preferences' && pred(f), 10_000, from)

  it('opens the chat on the signed-in engine, refuses a signed-out main agent and pushes sign-in changes', async () => {
    // Earlier cases swap the runtime; the dashboard routes announce sign-ins
    // of the runtime they were registered with (one per server in production).
    const { Hono } = await import('hono')
    const { registerCodexAccountRoutes } = await import('../dashboard/controllers/codex-account')
    const dashboard = new Hono()
    registerCodexAccountRoutes(dashboard, () => runtimeMod.codexRuntime())
    claudeMonitor.record({ loggedIn: false })
    const client = await Client.open(port)
    // Main agent Claude, Claude signed out, ChatGPT signed in → a ChatGPT chat, with the reason.
    const created = await createChat(client, { engine: 'claude', token: 'tok-b' })
    expect(created).toMatchObject({ type: 'session:created', engine: 'codex' })
    expect(created.engineNotice).toContain(
      'Claude is not signed in on this Bridge server. This chat runs ChatGPT instead',
    )
    expect(await prefs(client, () => true, 0)).toMatchObject({
      defaultEngine: 'claude',
      auth: { claude: { loggedIn: false, reason: 'Claude is not signed in on this Bridge server.' } },
    })

    let from = client.frames.length
    client.send({ type: 'agent:set-default-engine', engine: 'codex' })
    expect(await prefs(client, (f) => f.defaultEngine === 'codex', from)).not.toHaveProperty('error')
    from = client.frames.length
    client.send({ type: 'agent:set-default-engine', engine: 'claude' })
    expect(await prefs(client, (f) => 'error' in f, from)).toMatchObject({
      error: 'Claude is not signed in on this Bridge server.',
      defaultEngine: 'codex',
    })

    // `claude login` on the server: the selector learns it without a reconnect.
    from = client.frames.length
    claudeMonitor.record({ loggedIn: true })
    expect(await prefs(client, (f) => f.auth?.claude?.loggedIn === true, from)).toMatchObject({
      auth: { claude: { loggedIn: true, reason: null }, codex: { loggedIn: true } },
    })

    // ChatGPT sign-out from the dashboard, then nothing signed in at all.
    from = client.frames.length
    await dashboard.request('/api/dashboard/codex/logout', { method: 'POST' })
    expect(await prefs(client, (f) => f.auth?.codex?.loggedIn === false, from)).toMatchObject({
      auth: { claude: { loggedIn: true }, codex: { reason: 'ChatGPT is not signed in on this Bridge server.' } },
    })
    from = client.frames.length
    claudeMonitor.record({ loggedIn: false })
    expect(await prefs(client, (f) => f.auth?.claude?.loggedIn === false, from)).toMatchObject({
      auth: { claude: { loggedIn: false }, codex: { loggedIn: false } },
    })

    // The administrator signs ChatGPT in again: pushed as well.
    from = client.frames.length
    await dashboard.request('/api/dashboard/codex/login', { method: 'POST' })
    expect(await prefs(client, (f) => f.auth?.codex?.loggedIn === true, from)).toMatchObject({
      auth: { claude: { loggedIn: false }, codex: { loggedIn: true, reason: null } },
    })
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)
})

// Field lessons of the Codex agent driver (same app-server protocol), end to end.
describe('codex chat survives the app-server and reports a stalled turn', () => {
  const notice = (needle: string) => (e: Record<string, any>) =>
    e.type === 'system' && typeof e.content === 'string' && e.content.includes(needle)

  // Each case gets a fresh crash history; the storm case keeps the defaults.
  async function freshRuntime(policy?: import('../codex/codex-host').RestartPolicy) {
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime({}, policy))
  }
  beforeEach(() => freshRuntime({ stormCrashes: 10, maxCrashes: 10 }))

  it('keeps the app-server after a completed turn, and resumes the thread on a restarted one after a crash', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    const runtime = runtimeMod.codexRuntime()
    const host = await runtime.host()
    await say(client, 'first', 'c1')
    await client.entry((e) => text(e).startsWith('echo: first'))
    // A finished turn is not a finished process: nothing restarts.
    await new Promise((r) => setTimeout(r, 100))
    expect(await runtime.host()).toBe(host)
    expect(host.alive).toBe(true)

    await say(client, '/fake-crash', 'c2')
    await client.entry(notice('Restarting it and resuming this conversation'))
    await client.entry(notice('Resumed the conversation on a restarted ChatGPT app-server'))
    const restarted = await runtime.host()
    expect(restarted).not.toBe(host)
    expect(host.crashed).toBe(true)

    // Same Bridge session, same thread, new app-server.
    expect(await say(client, 'after crash', 'c3')).toMatchObject({ state: 'read' })
    await client.entry((e) => text(e).startsWith('echo: after crash'))
    expect(client.frames.some((f) => f.type === 'session:exit')).toBe(false)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('queues a message sent during the restart and delivers it to the resumed thread', async () => {
    // Every app-server start takes 800 ms, so the restart is still running below.
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_START_DELAY_MS: '800' }, { stormCrashes: 10 }))
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, '/fake-crash', 'q1')
    await client.entry(notice('Restarting it and resuming this conversation'))
    // Sent during the restart: waits for the resume instead of failing.
    const from = client.frames.length
    client.send({ type: 'session:submitText', data: 'queued', submissionId: 'q2' })
    await client.next((f) => f.type === 'session:submission' && f.id === 'q2' && f.state === 'read', 15_000)
    // Whether the crashed turn still counted as running when it arrived is
    // timing: it may first be held ('queued'), never refused or returned.
    const states = client.frames
      .slice(from)
      .filter((f) => f.type === 'session:submission' && f.id === 'q2')
      .map((f) => f.state)
    expect(states.at(-1)).toBe('read')
    expect(states.slice(0, -1).every((state) => state === 'queued')).toBe(true)
    await client.entry((e) => text(e).startsWith('echo: queued'))
    // Delivered once, to the resumed thread.
    expect(client.entries().filter((e) => text(e).startsWith('echo: queued'))).toHaveLength(1)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('reports a turn that goes silent and clears the report when it ends', async () => {
    process.env.BRIDGE_CODEX_STALL_MS = '200'
    try {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      await say(client, '/fake-hang', 'h1')
      const stalled = await client.entry(notice('No response from ChatGPT'))
      expect(stalled.level).toBe('warning')
      client.send({ type: 'session:interrupt' })
      await client.entry((e) => e.type === 'system' && e.interruptedByUser === true)
      // A normal turn afterwards is not reported.
      const before = client.entries().filter(notice('No response from ChatGPT')).length
      await say(client, 'quick', 'h2')
      await client.entry((e) => text(e).startsWith('echo: quick'))
      await new Promise((r) => setTimeout(r, 400))
      expect(client.entries().filter(notice('No response from ChatGPT')).length).toBe(before)
      client.send({ type: 'session:end' })
      client.close()
    } finally {
      delete process.env.BRIDGE_CODEX_STALL_MS
    }
  }, 30_000)

  it('stops restarting after a crash storm and ends the chat with the reason', async () => {
    await freshRuntime() // default policy: two crashes right after start = storm
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, '/fake-crash', 's1')
    await client.entry(notice('Resumed the conversation'))
    await say(client, '/fake-crash', 's2')
    const failed = await client.entry(notice('ChatGPT could not be restarted'))
    expect(failed.content).toContain('restarts are paused')
    expect(await client.next((f) => f.type === 'session:exit')).toBeTruthy()
    client.close()
  }, 30_000)

  it('refuses a second session on a thread that is already open', async () => {
    const a = await Client.open(port)
    await createChat(a, { engine: 'codex' })
    await say(a, 'owner', 'd1')
    await a.entry((e) => text(e).startsWith('echo: owner'))
    const conv = (await a.next((f) => f.type === 'session:conversation-id')).conversationId
    const runtime = runtimeMod.codexRuntime()
    const { CodexAgentSession } = await import('../codex/codex-session')
    await expect(
      CodexAgentSession.start({ host: await runtime.host(), cwd: state.home, resumeThreadId: conv }),
    ).rejects.toThrow('already open in another Bridge session')
    a.send({ type: 'session:end' })
    a.close()
  }, 30_000)
})

// One chat, one conversation across engines (conversation/manifest.ts): the
// tab keeps its conversation id, the joining engine starts with the history.
describe('engine switch inside one chat', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
    vi.stubEnv('BRIDGE_FAKE_CLI_HOME', state.home)
    claudeMonitor.record({ loggedIn: true })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    claudeMonitor.record({ loggedIn: false })
  })

  async function switchTo(client: Client, engine: string, model: string) {
    const from = client.frames.length
    const t0 = performance.now()
    client.send({ type: 'session:switch-engine', engine, model })
    const restarted = await client.next(
      (f) => f.type === 'session:restarted' || f.type === 'session:engine-switch-failed',
      15_000,
      from,
    )
    return { restarted, from, ms: performance.now() - t0 }
  }
  const after = (client: Client, from: number) => (pred: (e: Record<string, any>) => boolean) =>
    client.entry(
      (e) => pred(e) && client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= from,
      15_000,
    )
  /** A new answer: the replay after a switch repeats earlier ones after `from`. */
  const answerAfter = (client: Client, from: number, prefix: string) => {
    const old = new Set(
      client.frames
        .slice(0, from)
        .filter((f) => f.type === 'jsonl:entries')
        .flatMap((f) => f.entries.map((e: Record<string, any>) => e.uuid)),
    )
    return after(client, from)((e) => e.type === 'assistant' && text(e).startsWith(prefix) && !old.has(e.uuid))
  }

  it('registers the workspace policy before a tool call after reconnect, cold resume and both engine switches', async () => {
    const { getUserSyncDir, getProjectSyncDir } = await import('../sync/storage')
    const owner = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
    const project = getProjectSyncDir(owner, '/work/project')
    fs.mkdirSync(project, { recursive: true })
    const pluginFile = path.join(project, 'codex-tool-hooks.json')
    fs.writeFileSync(pluginFile, '[]')
    const directory = getUserSyncDir(owner)
    fs.mkdirSync(directory, { recursive: true })
    const settings = path.join(directory, 'settings.json')
    const old = fs.existsSync(settings) ? fs.readFileSync(settings) : null
    const handler = { type: 'command', command: 'reviewed-fixture' }
    fs.writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [handler] }] } }))
    async function inspect(frame: Record<string, any>, engine: string) {
      expect(frame.engine).toBe(engine)
      const response = await app.request('/api/hooks/active/' + frame.sessionId, {
        headers: { authorization: 'Bearer tok-a' },
      })
      expect(response.status).toBe(200)
      expect((await response.json()).hooks).toContainEqual(
        expect.objectContaining({
          event: 'PreToolUse',
          matcher: 'Read',
          handler,
          effectiveHost: 'local',
          source: { kind: 'user', client: true },
        }),
      )
    }
    let client = await Client.open(port)
    try {
      const created = await createChat(client, { engine: 'codex' })
      await inspect(created, 'codex')
      await say(client, 'start sample', 'hook-reconnect')
      const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
      await client.entry((e) => text(e).startsWith('echo: start sample'))
      client.close()
      const resume = {
        type: 'session:resume',
        token: 'tok-a',
        engine: 'codex',
        conversationId,
        protocolVersion: 1,
        codexHookProtocol: 1,
        cwd: '/work/project',
      }
      client = await Client.open(port)
      fs.unlinkSync(pluginFile)
      client.send(resume)
      expect(await client.next((f) => f.type === 'session:error' || f.type === 'session:created')).toMatchObject({
        type: 'session:created',
        reattached: true,
        sessionId: created.sessionId,
      })
      client.close()
      client = await Client.open(port)
      fs.writeFileSync(pluginFile, '[]')
      client.send(resume)
      const live = await client.next((f) => f.type === 'session:created')
      expect(live).toMatchObject({ reattached: true, sessionId: created.sessionId })
      await inspect(live, 'codex')
      let older = await Client.open(port)
      try {
        older.send({ ...resume, codexHookProtocol: undefined, hookSyncFailed: true })
        expect(await older.next((f) => f.type === 'session:error' || f.type === 'session:created')).toMatchObject({
          type: 'session:error',
          error: expect.stringContaining('synchronized'),
        })
        older.close()
        older = await Client.open(port)
        fs.unlinkSync(pluginFile)
        older.send({ ...resume, codexHookProtocol: undefined })
        expect(await older.next((f) => f.type === 'session:error' || f.type === 'session:created')).toMatchObject({
          type: 'session:created',
          reattached: true,
          sessionId: created.sessionId,
        })
        fs.writeFileSync(pluginFile, '[]')
      } finally {
        older.close()
      }
      // The successful reattach above transferred ownership away from this socket.
      client.close()
      client = await Client.open(port)
      client.send(resume)
      await client.next((f) => f.type === 'session:created')
      client.send({ type: 'session:end' })
      await client.next((f) => f.type === 'session:exit')
      client.close()
      client = await Client.open(port)
      client.send(resume)
      const cold = await client.next((f) => f.type === 'session:created')
      expect(cold.sessionId).not.toBe(created.sessionId)
      await inspect(cold, 'codex')
      await inspect((await switchTo(client, 'claude', 'claude-sonnet-5-5')).restarted, 'claude')
      await inspect((await switchTo(client, 'codex', 'gpt-fake')).restarted, 'codex')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
      fs.rmSync(pluginFile, { force: true })
      if (old) fs.writeFileSync(settings, old)
      else fs.rmSync(settings, { force: true })
    }
  }, 30_000)

  it('keeps instructions scoped to the active project on create, resume and engine switch', async () => {
    const { tokenHash, getUserSyncDir, getProjectSyncDir } = await import('../sync/routes')
    const owner = tokenHash('tok-a')
    const projectA = '/work/instructions-a'
    const projectB = '/work/instructions-b'
    const markers = [
      [getUserSyncDir(owner), 'CLAUDE.md', 'SHARED-INSTRUCTION'],
      [getProjectSyncDir(owner, projectA), 'AGENTS.md', 'PROJECT-ALPHA'],
      [getProjectSyncDir(owner, projectB), 'AGENTS.md', 'PROJECT-BETA'],
    ] as const
    const file = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const instructionsAfter = (offset: number, method: string) => {
      const rows = fs
        .readFileSync(file)
        .subarray(offset)
        .toString()
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      const matching = rows.filter((row) => row.method === method)
      expect(matching).toHaveLength(1)
      return matching[0].instructions as string
    }
    const offset = () => (fs.existsSync(file) ? fs.statSync(file).size : 0)
    const expectScope = (instructions: string, own: string, sibling: string) => {
      expect(instructions.split('SHARED-INSTRUCTION')).toHaveLength(2)
      expect(instructions.split(own)).toHaveLength(2)
      expect(instructions).not.toContain(sibling)
    }
    let a = await Client.open(port)
    const b = await Client.open(port)
    try {
      for (const [dir, name, value] of markers) {
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, name), value)
      }
      let start = offset()
      expect(await createChat(a, { engine: 'codex', cwd: projectA })).toMatchObject({ engine: 'codex' })
      expectScope(instructionsAfter(start, 'thread/start'), 'PROJECT-ALPHA', 'PROJECT-BETA')
      await say(a, 'hello', 'scope-first')
      await a.entry((e) => text(e).startsWith('echo: hello'))
      const { conversationId } = await a.next((f) => f.type === 'session:conversation-id')

      const created = await createChat(b, { engine: 'claude', cwd: projectB })
      expect(created).toMatchObject({ engine: 'claude' })
      expectScope(fs.readFileSync(path.join(created.settingsDir, 'CLAUDE.md'), 'utf8'), 'PROJECT-BETA', 'PROJECT-ALPHA')
      start = offset()
      expect((await switchTo(b, 'codex', 'gpt-fake')).restarted.engine).toBe('codex')
      expectScope(instructionsAfter(start, 'thread/start'), 'PROJECT-BETA', 'PROJECT-ALPHA')

      a.send({ type: 'session:end' })
      await a.next((f) => f.type === 'session:exit')
      a.close()
      a = await Client.open(port)
      start = offset()
      a.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, cwd: projectA, conversationId })
      expect(await a.next((f) => f.type === 'session:created')).toMatchObject({ engine: 'codex' })
      expectScope(instructionsAfter(start, 'thread/resume'), 'PROJECT-ALPHA', 'PROJECT-BETA')
    } finally {
      for (const c of [a, b]) {
        c.send({ type: 'session:end' })
        c.close()
      }
      for (const [dir, name] of markers) fs.rmSync(path.join(dir, name), { force: true })
    }
  }, 40_000)

  it('changes an untouched Claude chat before its first turn and keeps the native identity', async () => {
    const { getSession } = await import('./session-manager')
    const { pristineClaudeChatId } = await import('./claude-permissions')
    const launched = vi.spyOn(await import('./session-plugin-args'), 'buildSessionClaudeArgs')
    const client = await Client.open(port)
    try {
      const created = await createChat(client, { engine: 'claude' })
      const session = getSession(created.sessionId)!
      // Same shape as Claude Code 2.1.328: authenticated startup has the native
      // identity, with no permission_mode until UserPromptSubmit or Stop.
      const startup = await client.next((f) => f.type === 'session:claude-permissions' && f.available?.includes('plan'))
      // The spawn arguments already establish the effective mode before that hook.
      expect(startup.selected).toBe('bypassPermissions')
      // Mode availability no longer implies that SessionStart has supplied the
      // native identity. Wait for its permission publication before restarting.
      await client.next((f) => f.type === 'session:claude-permissions' && !!pristineClaudeChatId(session))
      const id = pristineClaudeChatId(session)!
      expect(id).toBeTruthy()
      expect(session.cliConversationId).toBeNull()
      client.send({ type: 'session:change-claude-permission-mode', mode: 'plan', sessionId: session.id })
      const fresh = await client.next((f) => f.type === 'session:restarted', 15000)
      const args = launched.mock.results.at(-1)!.value
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan')
      expect(args[args.indexOf('--session-id') + 1]).toBe(id)
      expect(args).not.toContain('--resume')
      expect(getSession(fresh.sessionId)!.settingsDir).toBe(session.settingsDir)
    } finally {
      launched.mockRestore()
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 30000)

  it('resumes a native Claude PTY in the selected mode and retains it on cold restore', async () => {
    const { getSession } = await import('./session-manager')
    const { sessionCliControl } = await import('./session-cli-control')
    const { listSession } = await import('../hooks/registry')
    const launcher = await import('./session-plugin-args')
    const launched = vi.spyOn(launcher, 'buildSessionClaudeArgs')
    let client = await Client.open(port)
    try {
      const created = await createChat(client, { engine: 'claude' })
      expect(created.type).toBe('session:created')
      await say(client, '/fake-note permission-fixture', 'test-mode')
      const reply = await client.entry((e) => e.type === 'assistant' && text(e).includes('noted: permission-fixture'))
      const binding = getSession(created.sessionId)!
      const id = binding.cliConversationId!
      expect(id).toBeTruthy()
      // The fixture clock is fixed. Supply a current completed reply together
      // with the permission_mode and terminal OSC the fixture omits on
      // ordinary turns. Supply the documented signals; the actual PTY, WS, HTTP
      // authentication, transcript, resume orchestration and spawn args are real.
      fs.appendFileSync(
        binding.jsonlWatcher!.getFilePath()!,
        JSON.stringify({
          ...reply,
          uuid: reply.uuid + '-end',
          timestamp: new Date().toISOString(),
          message: { ...reply.message, stop_reason: 'end_turn' },
        }) + '\n',
      )
      const observe = async (session: typeof binding, mode: string) => {
        const stop = listSession(session.id).find((h) => h.source.kind === 'bridge' && h.event === 'Stop')!
        return app.request('/api/hooks/' + session.id + '/Stop/' + stop.id, {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + session.mcpToken,
            'content-type': 'application/json',
            'X-Bridge-Hook-Relay': 'command',
          },
          body: JSON.stringify({ hook_event_name: 'Stop', permission_mode: mode, session_id: id, cwd: '/fixture' }),
        })
      }
      expect((await observe(binding, 'default')).status).toBe(200)
      sessionCliControl(binding)!.parser.feed('\x1b]7501;app=claude-code:state=idle\x07')
      const { permissionChangeBlocker } = await import('./claude-permissions')
      await vi.waitFor(() => expect(permissionChangeBlocker(binding)).toBeUndefined(), { timeout: 4000 })
      const cursor = client.frames.length
      client.send({ type: 'session:change-claude-permission-mode', sessionId: binding.id, mode: 'plan' })
      const fresh = await client.next((f) => f.type === 'session:restarted', 15000, cursor)
      expect(fresh.sessionId).not.toBe(binding.id)
      const args = launched.mock.results.at(-1)!.value
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan')
      expect(args[args.indexOf('--resume') + 1]).toBe(id)
      expect(args).not.toContain('--dangerously-skip-permissions')
      const requested = await client.next(
        (f) => f.type === 'session:claude-permissions' && f.sessionId === fresh.sessionId,
        10000,
        cursor,
      )
      expect(requested.requested).toBe('plan')
      expect(requested.selected).toBe('plan')
      expect((await observe(getSession(fresh.sessionId)!, 'plan')).status).toBe(200)
      await client.next((f) => f.type === 'session:claude-permissions' && f.selected === 'plan', 10000, cursor)
      client.send({ type: 'session:end' })
      await client.next((f) => f.type === 'session:exit', 10000, cursor)
      client.close()
      client = await Client.open(port)
      client.send({ type: 'session:resume', token: 'tok-a', conversationId: id, engine: 'claude' })
      const cold = await client.next((f) => f.type === 'session:created')
      const coldArgs = launched.mock.results.at(-1)!.value
      expect(coldArgs[coldArgs.indexOf('--permission-mode') + 1]).toBe('plan')
      expect(coldArgs[coldArgs.indexOf('--resume') + 1]).toBe(id)
      expect(coldArgs).not.toContain('--dangerously-skip-permissions')
      expect(getSession(cold.sessionId)!.launchConfig?.claudePermissionMode).toBe('plan')
      expect((await switchTo(client, 'codex', 'gpt-fake')).restarted.engine).toBe('codex')
      const back = (await switchTo(client, 'claude', 'claude-opus-5-5')).restarted
      expect(back.engine).toBe('claude')
      expect(getSession(back.sessionId)!.launchConfig?.claudePermissionMode).toBe('plan')
      const returnedArgs = launched.mock.results.at(-1)!.value
      expect(returnedArgs[returnedArgs.indexOf('--permission-mode') + 1]).toBe('plan')
      expect(returnedArgs).not.toContain('--dangerously-skip-permissions')
    } finally {
      launched.mockRestore()
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 30000)

  it('publishes the external catalog before Codex discovery on create, resume and engine switch', async () => {
    const file = path.join(state.home, 'first-tools.json')
    const capture = { FAKE_CODEX_CAPTURE_INITIAL_TOOLS: file }
    const previous = runtimeMod.codexRuntime()
    runtimeMod.setCodexRuntimeForTests(newRuntime(capture))
    let client = await Client.open(port)
    const externalTools = (name: string) => [{ name, description: 'Synthetic tool', inputSchema: { type: 'object' } }]
    const catalog = () => JSON.parse(fs.readFileSync(file, 'utf8')) as string[]
    try {
      expect(
        await createChat(client, { engine: 'codex', cwd: state.home, externalTools: externalTools('first_tool') }),
      ).toMatchObject({ type: 'session:created' })
      expect(catalog()).toContain('first_tool')
      await say(client, 'first turn', 'catalog-create')
      await client.entry((e) => text(e).startsWith('echo: first turn'))
      const conversationId = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
      client.send({ type: 'session:end' })
      await client.next((f) => f.type === 'session:exit')
      client.close()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime(capture))
      client = await Client.open(port)
      client.send({
        type: 'session:resume',
        token: 'tok-a',
        conversationId,
        cwd: state.home,
        protocolVersion: 1,
        externalTools: externalTools('resumed_tool'),
      })
      await client.next((f) => f.type === 'session:created')
      expect(catalog()).toContain('resumed_tool')
      expect(catalog()).not.toContain('first_tool')
      expect((await switchTo(client, 'claude', 'claude-sonnet-5-5')).restarted.engine).toBe('claude')
      fs.unlinkSync(file)
      expect((await switchTo(client, 'codex', 'gpt-fake')).restarted.engine).toBe('codex')
      expect(catalog()).toContain('resumed_tool')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(previous)
    }
  }, 30_000)

  it.each(['claude', 'codex'] as const)(
    'preserves answers across an empty segment on return to %s',
    async (first) => {
      const client = await Client.open(port)
      const other = first === 'codex' ? 'claude' : 'codex'
      const model = { codex: 'gpt-fake', claude: 'claude-sonnet-5-5' }
      try {
        expect(await createChat(client, { engine: first, cwd: state.home })).toMatchObject({ engine: first })
        await say(client, first === 'claude' ? '/fake-note 4217' : 'remember 4217', 'handoff-first')
        const original = text(await client.entry((e) => e.type === 'assistant' && text(e).includes('4217')))
        expect((await switchTo(client, other, model[other])).restarted.engine).toBe(other)
        expect((await switchTo(client, first, model[first])).restarted.engine).toBe(first)
        // The engine continues its own session, and the other one said
        // nothing meanwhile: no history block is handed to it.
        let from = client.frames.length
        await say(client, '/fake-recall previously selected', 'handoff-selection')
        expect(text(await answerAfter(client, from, 'recall:'))).not.toContain('previously selected:')
        from = client.frames.length
        await say(client, '/fake-recall 4217', 'handoff-answer')
        expect(text(await answerAfter(client, from, 'recall:'))).toContain(original)
      } finally {
        client.send({ type: 'session:end' })
        client.close()
      }
    },
    45_000,
  )

  it('carries the conversation Claude → ChatGPT → Claude in the same chat and resumes it', async () => {
    const client = await Client.open(port)
    expect(await createChat(client, { engine: 'claude' })).toMatchObject({ type: 'session:created', engine: 'claude' })
    await say(client, '/fake-note 4217', 'n1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 4217', 15_000)
    const first = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    // The engine's catalog names the model in the switch line once it has been read.
    const catalogAt = client.frames.length
    client.send({ type: 'codex:models', token: 'tok-a' })
    await client.next((f) => f.type === 'codex:models', 15_000, catalogAt)

    // Claude → ChatGPT: same socket, same chat; the conversation gets its own id.
    const toGpt = await switchTo(client, 'codex', 'gpt-fake')
    expect(toGpt.restarted).toMatchObject({ type: 'session:restarted', engine: 'codex', model: 'gpt-fake' })
    expect(toGpt.restarted.engineSwitch.prepareMs).toBeLessThan(200)
    // The joining ChatGPT offers its task modes as a new ChatGPT chat does.
    expect(toGpt.restarted.codexCollaboration).toEqual({ selected: 'default', available: ['default', 'plan'] })
    expect(client.frames.slice(toGpt.from).some((f) => f.type === 'jsonl:status' && f.compacted)).toBe(true)
    const id = (
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId !== first, 15_000, toGpt.from)
    ).conversationId
    const since = after(client, toGpt.from)
    await since((e) => e.type === 'assistant' && text(e) === 'noted: 4217') // history replayed into the chat
    await since((e) => e.subtype === 'engine_switch' && e.model === 'gpt-fake' && e.content === '→ GPT Fake')
    let mark = client.frames.length
    await say(client, '/fake-recall 4217', 'g1')
    const gptRecall = await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:'))
    expect(text(gptRecall)).toContain('noted: 4217')
    mark = client.frames.length
    await say(client, 'my dog is called Sharik', 'g2')
    await after(client, mark)((e) => text(e).startsWith('echo: my dog is called Sharik'))

    // ChatGPT → Claude: the new Claude session knows both segments.
    const toClaude = await switchTo(client, 'claude', 'claude-sonnet-5-5')
    expect(toClaude.restarted).toMatchObject({ engine: 'claude', model: 'claude-sonnet-5-5' })
    const back = after(client, toClaude.from)
    // The divider names the model as its engine's list does.
    await back((e) => e.subtype === 'engine_switch' && e.model === 'claude-sonnet-5-5' && e.content === '→ Sonnet 5.5')
    expect((await client.next((f) => f.type === 'session:conversation-id', 15_000, toClaude.from)).conversationId).toBe(
      id,
    )
    mark = client.frames.length
    await say(client, '/fake-recall Sharik', 'c2')
    const claudeRecall = await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:'))
    expect(text(claudeRecall)).toContain('my dog is called Sharik')
    mark = client.frames.length
    await say(client, '/fake-recall 4217', 'c3')
    expect(text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))).toContain(
      'noted: 4217',
    )
    console.info('engine switch timings', {
      toGpt: toGpt.restarted.engineSwitch,
      toGptMs: Math.round(toGpt.ms),
      toClaude: toClaude.restarted.engineSwitch,
      toClaudeMs: Math.round(toClaude.ms),
    })

    // One transcript: every segment on one parent chain, two switch markers.
    const { SESSIONS_BASE } = await import('./session-settings')
    const { unifiedLogPath } = await import('../conversation/conversation')
    const dir = path.join(
      SESSIONS_BASE,
      'tid-a-' + (await import('./session-settings')).sanitizeDirName('/work/project'),
      id,
    )
    const log = fs
      .readFileSync(unifiedLogPath({ id, dir }), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(log.filter((e) => e.subtype === 'engine_switch')).toHaveLength(2)
    const byUuid = new Map(log.map((e) => [e.uuid, e]))
    const chain: any[] = []
    for (let e = log.filter((x) => !x.isSidechain).at(-1); e; e = byUuid.get(e.parentUuid)) chain.push(e)
    const chained = chain.map(text)
    for (const needle of ['noted: 4217', 'echo: my dog is called Sharik [model=gpt-fake effort=high]'])
      expect(chained).toContain(needle)
    expect(chain.at(-1)).toMatchObject({ sessionId: first }) // back into the chat's first segment

    client.send({ type: 'session:end' })
    client.close()

    // Reopening the chat resumes the conversation on its current engine.
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', conversationId: id, protocolVersion: 1, cwd: '/work/project' })
    expect(await again.next((f) => f.type === 'session:created' || f.type === 'session:error', 15_000)).toMatchObject({
      type: 'session:created',
      engine: 'claude',
    })
    await again.entry((e) => e.type === 'assistant' && text(e) === 'noted: 4217', 15_000)
    await again.entry((e) => text(e).startsWith('echo: my dog is called Sharik'), 15_000)
    again.send({ type: 'session:end' })
    again.close()
  }, 60_000)

  it('REAL119: receipts after a switch carry the user text, the engine gets the history, both ways', async () => {
    const client = await Client.open(port)
    const receipts = (id: string) => client.frames.filter((f) => f.type === 'session:submission' && f.id === id)
    const settled = (id: string, from: number) =>
      client.next(
        (f) => f.type === 'session:submission' && f.id === id && ['read', 'fallback', 'uncertain'].includes(f.state),
        15_000,
        from,
      )
    expect(await createChat(client, { engine: 'claude' })).toMatchObject({ engine: 'claude' })
    await say(client, '/fake-note 5307', 'r1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 5307', 15_000)

    // Claude → ChatGPT: the first turn carries the hidden history.
    await switchTo(client, 'codex', 'gpt-fake')
    let mark = client.frames.length
    client.send({ type: 'session:submitText', data: 'first on gpt', submissionId: 'g1' })
    expect(await settled('g1', mark)).toMatchObject({ state: 'read', text: 'first on gpt' })
    await after(client, mark)((e) => text(e).startsWith('echo: first on gpt'))
    mark = client.frames.length
    await say(client, '/fake-recall 5307', 'g2')
    expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: 5307')

    // ChatGPT → Claude: same contract on the terminal/mod path.
    await switchTo(client, 'claude', 'claude-sonnet-5-5')
    mark = client.frames.length
    client.send({ type: 'session:submitText', data: 'first on claude', submissionId: 'c1' })
    await settled('c1', mark)
    mark = client.frames.length
    await say(client, '/fake-recall 5307', 'c2')
    expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: 5307')
    for (const [id, typed] of [
      ['g1', 'first on gpt'],
      ['g2', '/fake-recall 5307'],
      ['c1', 'first on claude'],
      ['c2', '/fake-recall 5307'],
    ] as const) {
      expect(receipts(id).length).toBeGreaterThan(0)
      for (const r of receipts(id)) expect(r.text).toBe(typed)
    }
    client.send({ type: 'session:end' })
    client.close()
  }, 60_000)

  it('REAL119: the model gets its exact id and effort: new chat, effort change, both switches, resume', async () => {
    const client = await Client.open(port)
    // What the engine was actually told (instructions, inputs), not a helper's output.
    const told = async (word: string, id: string) => {
      const mark = client.frames.length
      await say(client, `/fake-recall ${word}`, id)
      const answer = await answerAfter(client, mark, 'recall:')
      return text(answer)
        .slice('recall: '.length)
        .split(' | ')
        .filter((line) => !line.startsWith('/fake-recall'))
    }
    // A new ChatGPT chat that picked neither model nor effort: the catalog default.
    await createChat(client, { engine: 'codex' })
    expect(await told('chat runs', 'm1')).toEqual([
      'This chat runs on the model `gpt-fake` with reasoning effort `medium`.',
    ])
    client.send({ type: 'session:change-effort', effort: 'high' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'high')
    expect((await told('chat runs', 'm2')).at(-1)).toBe(
      'This chat runs on the model `gpt-fake` with reasoning effort `high`.',
    )
    // ChatGPT → Claude: the Claude CLI is told its effort (it names its id itself).
    await switchTo(client, 'claude', 'claude-sonnet-5-5')
    expect(await told('reasoning effort', 'm3')).toContain(
      'This chat was started with reasoning effort `high`. A later `/effort` command, or a Bridge note in a user message that names a new reasoning effort, sets the current level.',
    )
    // Claude → ChatGPT: the joining engine keeps the chat's effort. It
    // continues its own thread, which was told the earlier model: the line
    // for the new model and effort reaches it with this turn.
    await switchTo(client, 'codex', 'gpt-fake-mini')
    expect(await told('chat runs', 'm4')).toContain(
      'This chat runs on the model `gpt-fake-mini` with reasoning effort `high`.',
    )
    const id = client.frames.filter((f) => f.type === 'session:conversation-id').at(-1)!.conversationId
    client.send({ type: 'session:end' })
    client.close()
    // Reopened: the resumed thread keeps the line it was given, no second copy.
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', conversationId: id, protocolVersion: 1, cwd: '/work/project' })
    await again.next((f) => f.type === 'session:created', 15_000)
    const mark = again.frames.length
    again.send({ type: 'session:submitText', data: '/fake-recall chat runs', submissionId: 'm5' })
    // The reopened chat replays the earlier answers: only a new one counts.
    const earlier = new Set(client.entries().map((e) => e.uuid))
    const answer = await again.entry(
      (e) =>
        e.type === 'assistant' &&
        text(e).startsWith('recall:') &&
        !earlier.has(e.uuid) &&
        again.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= mark,
      15_000,
    )
    expect(text(answer)).toContain('This chat runs on the model `gpt-fake-mini` with reasoning effort `high`.')
    again.send({ type: 'session:end' })
    again.close()
  }, 60_000)

  it('continues its own codex thread on the model picked for the switch, not the one chosen in it before', async () => {
    const client = await Client.open(port)
    try {
      await createChat(client, { engine: 'codex' })
      client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
      await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini')
      await say(client, 'first on mini', 'k1')
      await client.entry((e) => text(e).startsWith('echo: first on mini'))
      await switchTo(client, 'claude', 'claude-sonnet-5-5')
      const back = await switchTo(client, 'codex', 'gpt-fake')
      expect(back.restarted).toMatchObject({ engine: 'codex', model: 'gpt-fake' })
      const mark = client.frames.length
      await say(client, '/fake-recall chat runs', 'k2')
      const lines = text(await answerAfter(client, mark, 'recall:'))
        .slice('recall: '.length)
        .split(' | ')
      expect(lines.some((l) => l.startsWith('This chat runs on the model `gpt-fake` '))).toBe(true)
      // Its own thread is resumed on the model picked for the switch.
      const rpc = fs
        .readFileSync(path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
      expect(rpc.filter((r) => r.method === 'thread/resume').at(-1)?.model).toBe('gpt-fake')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 60_000)

  it('ChatGPT gets the Claude turns as its own thread history, with no hidden block, joining or returning', async () => {
    const client = await Client.open(port)
    try {
      await createChat(client, { engine: 'claude' })
      await say(client, '/fake-note HERON-1', 'n1')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: HERON-1', 15_000)
      const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
      const rpcSince = (from: number) =>
        (fs.existsSync(rpcFile) ? fs.readFileSync(rpcFile, 'utf8').split('\n').filter(Boolean) : [])
          .slice(from)
          .map((l) => JSON.parse(l) as { method: string; instructions: string | null })
      const before = rpcSince(0).length
      // Joining: a new thread that already holds the Claude turns.
      const join = await switchTo(client, 'codex', 'gpt-fake')
      // It started exactly one thread — the session's own, with Bridge's
      // instructions — and no bare history thread beside it.
      const starts = rpcSince(before).filter((r) => r.method === 'thread/start')
      expect(starts).toHaveLength(1)
      expect(starts[0]!.instructions).toBeTruthy()
      expect(rpcSince(before).map((r) => r.method)).toContain('thread/inject_items')
      expect(join.restarted.engineSwitch.contextBytes).toBe(0)
      let mark = client.frames.length
      await say(client, '/fake-recall HERON-1', 'n2')
      expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: HERON-1')

      await switchTo(client, 'claude', 'claude-sonnet-5-5')
      await say(client, '/fake-note HERON-2', 'n3')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: HERON-2', 15_000)
      // Returning: its own thread, given the turns it missed.
      const back = await switchTo(client, 'codex', 'gpt-fake')
      expect(back.restarted.engineSwitch.contextBytes).toBe(0)
      mark = client.frames.length
      await say(client, '/fake-recall HERON-2', 'n4')
      const recall = text(await answerAfter(client, mark, 'recall:'))
      expect(recall).toContain('noted: HERON-2')
      expect(recall).not.toContain('bridge-context')
      expect(rpcSince(before).filter((r) => r.method === 'thread/inject_items').length).toBeGreaterThanOrEqual(2)
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 60_000)

  it('an app-server without thread/inject_items leaves the native Claude session working', async () => {
    const client = await Client.open(port)
    const working = runtimeMod.codexRuntime()
    try {
      await createChat(client, { engine: 'claude' })
      await say(client, '/fake-note EGRET-1', 'e1')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: EGRET-1', 15_000)
      // No native write capability: reject the switch before stopping Claude.
      runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_NO_INJECT: '1' }))
      const join = await switchTo(client, 'codex', 'gpt-fake')
      expect(join.restarted).toMatchObject({ type: 'session:engine-switch-failed' })
      expect(join.restarted.error).toContain('could not accept the conversation')
      expect(client.frames.slice(join.from).some((f) => f.type === 'session:restarted')).toBe(false)
      let mark = client.frames.length
      await say(client, '/fake-recall EGRET-1', 'e2')
      expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: EGRET-1')
      await say(client, '/fake-note EGRET-2', 'e3')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: EGRET-2', 15_000)
      const back = await switchTo(client, 'codex', 'gpt-fake')
      expect(back.restarted).toMatchObject({ type: 'session:engine-switch-failed' })
      mark = client.frames.length
      await say(client, '/fake-recall EGRET-2', 'e4')
      expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: EGRET-2')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(working)
    }
  }, 60_000)
  it('REAL120: the effort the chat shows is the one turn/start names and the model line states', async () => {
    const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const rpcCount = () =>
      fs.existsSync(rpcFile) ? fs.readFileSync(rpcFile, 'utf8').split('\n').filter(Boolean).length : 0
    const rpcSince = (from: number) =>
      fs
        .readFileSync(rpcFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .slice(from)
        .map(
          (line) =>
            JSON.parse(line) as {
              method: string
              model: string | null
              effort: string | null
              instructions: string | null
            },
        )
    let client = await Client.open(port)
    // One turn: what the engine ran it with (its echo), and what turn/start carried.
    const turn = async (message: string, id: string) => {
      const mark = client.frames.length
      const rpc = rpcCount()
      await say(client, message, id)
      const answer = text(await answerAfter(client, mark, `echo: ${message}`))
      const starts = rpcSince(rpc).filter((r) => r.method === 'turn/start')
      return { ran: /effort=(\w+)\]/.exec(answer)?.[1], sent: starts.map((r) => r.effort) }
    }
    const line = async (id: string) => {
      const mark = client.frames.length
      await say(client, '/fake-recall chat runs', id)
      return text(await answerAfter(client, mark, 'recall:'))
        .split(' | ')
        .filter((l) => l.startsWith('This chat runs'))
        .at(-1)
    }

    // (a) A new ChatGPT chat shows the effort its engine resolves (thread/start
    // gets that line); High picked in the selector reaches the first turn.
    let rpc = rpcCount()
    expect(await createChat(client, { engine: 'codex' })).toMatchObject({ effort: 'medium' })
    const start = rpcSince(rpc).find((r) => r.method === 'thread/start')!
    expect(start).toMatchObject({ effort: null })
    expect(start.instructions).toContain('This chat runs on the model `gpt-fake` with reasoning effort `medium`.')
    expect(await turn('a0', 'a0')).toEqual({ ran: 'medium', sent: ['medium'] })
    client.send({ type: 'session:change-effort', effort: 'high' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'high')
    expect(await turn('a1', 'a1')).toEqual({ ran: 'high', sent: ['high'] })
    expect(await line('a2')).toBe('This chat runs on the model `gpt-fake` with reasoning effort `high`.')
    client.send({ type: 'session:end' })
    client.close()

    // (b) Claude on High → ChatGPT: the chat stays on High in the UI and in the engine.
    client = await Client.open(port)
    expect(await createChat(client, { engine: 'claude' })).toMatchObject({ effort: 'high' })
    rpc = rpcCount()
    const { restarted } = await switchTo(client, 'codex', 'gpt-fake')
    expect(restarted).toMatchObject({ type: 'session:restarted', engine: 'codex', effort: 'high' })
    expect(rpcSince(rpc).find((r) => r.method === 'thread/start')!.instructions).toContain(
      'This chat runs on the model `gpt-fake` with reasoning effort `high`.',
    )
    expect(await turn('b1', 'b1')).toEqual({ ran: 'high', sent: ['high'] })

    // (c) The selector mid-chat: the next turn and the line follow it, both ways.
    client.send({ type: 'session:change-effort', effort: 'low' })
    expect(await client.next((f) => f.type === 'session:model-changed')).toMatchObject({ effort: 'low', inPlace: true })
    expect(await turn('c1', 'c1')).toEqual({ ran: 'low', sent: ['low'] })
    expect(await line('c2')).toBe('This chat runs on the model `gpt-fake` with reasoning effort `low`.')
    const back = client.frames.length
    client.send({ type: 'session:change-effort', effort: 'high' })
    expect(await client.next((f) => f.type === 'session:model-changed', 10_000, back)).toMatchObject({ effort: 'high' })
    expect(await turn('c3', 'c3')).toEqual({ ran: 'high', sent: ['high'] })
    expect(await line('c4')).toBe('This chat runs on the model `gpt-fake` with reasoning effort `high`.')

    // Reopened (thread/resume): the chat still shows and runs High.
    const conversationId = client.frames.filter((f) => f.type === 'session:conversation-id').at(-1)!.conversationId
    const { findSessionByConversation } = await import('./session-core')
    client.send({ type: 'session:end' })
    // The end and resume travel on different sockets. Wait for the old owner
    // to stop; otherwise a valid live reattach need not call thread/resume.
    await vi.waitFor(() => expect(findSessionByConversation('tid-a', conversationId)).toBeUndefined())
    client.close()
    client = await Client.open(port)
    rpc = rpcCount()
    client.send({ type: 'session:resume', token: 'tok-a', conversationId, protocolVersion: 1, cwd: '/work/project' })
    expect(await client.next((f) => f.type === 'session:created', 15_000)).toMatchObject({ effort: 'high' })
    expect(client.frames.find((f) => f.type === 'session:created')?.reattached).not.toBe(true)
    expect(rpcSince(rpc).some((r) => r.method === 'thread/resume')).toBe(true)
    expect(await turn('r1', 'r1')).toEqual({ ran: 'high', sent: ['high'] })

    // (d) ChatGPT → Claude keeps it too.
    const toClaude = await switchTo(client, 'claude', 'claude-sonnet-5-5')
    expect(toClaude.restarted).toMatchObject({ engine: 'claude', effort: 'high' })
    client.send({ type: 'session:end' })
    client.close()
  }, 90_000)
  it("keeps the chat's standing instructions across Claude → ChatGPT → Claude, exactly once", async () => {
    const client = await Client.open(port)
    const basePrompt = 'Standing rule BP-MARK-5521: answer tersely.'
    await createChat(client, { engine: 'claude', basePrompt })
    await say(client, '/fake-note 9', 'b1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 9', 15_000)

    const toGpt = await switchTo(client, 'codex', 'gpt-fake')
    expect(toGpt.restarted).toMatchObject({ type: 'session:restarted', engine: 'codex' })
    let mark = client.frames.length
    await say(client, '/fake-recall BP-MARK-5521', 'b2')
    const recall = text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))
    // The developer instructions of the codex thread carry the prompt, once.
    expect(recall).toContain('Standing rule BP-MARK-5521')
    expect(recall.split('BP-MARK-5521')).toHaveLength(2)

    // Back on Claude and on ChatGPT again: still there (the new segment keeps it too).
    expect((await switchTo(client, 'claude', 'claude-sonnet-5-5')).restarted).toMatchObject({ engine: 'claude' })
    expect((await switchTo(client, 'codex', 'gpt-fake')).restarted).toMatchObject({ engine: 'codex' })
    mark = client.frames.length
    await say(client, '/fake-recall BP-MARK-5521', 'b3')
    const again = text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))
    expect(again.split('Standing rule BP-MARK-5521')).toHaveLength(2)

    // Another chat without a prompt does not get this one.
    const other = await Client.open(port)
    await createChat(other, { engine: 'codex' })
    const from = other.frames.length
    await say(other, '/fake-recall BP-MARK-5521', 'o1')
    const none = await other.entry(
      (e) =>
        e.type === 'assistant' &&
        text(e).startsWith('recall:') &&
        other.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= from,
      15_000,
    )
    expect(text(none)).toBe('recall: nothing about BP-MARK-5521')
    for (const c of [client, other]) {
      c.send({ type: 'session:end' })
      c.close()
    }
  }, 60_000)

  // Each chain recalls only at its end: an earlier recall answer would put the
  // marker into the carried history and hide a lost prompt.
  const chains: Array<[string, string[]]> = [
    ['ChatGPT → Claude', ['codex', 'claude']],
    ['ChatGPT → Claude → ChatGPT', ['codex', 'claude', 'codex']],
    ['Claude → ChatGPT → Claude', ['claude', 'codex', 'claude']],
  ]
  const modelOf = (engine: string) => (engine === 'codex' ? 'gpt-fake' : 'claude-sonnet-5-5')
  it.each(chains)(
    "keeps the chat's standing instructions on %s",
    async (_name, [start, ...hops]) => {
      const client = await Client.open(port)
      const marker = `BP-HOP-${start}-${hops.length}`
      await createChat(client, { engine: start, basePrompt: `Standing rule ${marker}: answer tersely.` })
      await say(client, '/fake-note 7', 'h0')
      await client.entry((e) => e.type === 'assistant' && text(e).includes('7'), 15_000)
      for (const engine of hops) {
        expect((await switchTo(client, engine, modelOf(engine))).restarted).toMatchObject({
          type: 'session:restarted',
          engine,
        })
      }
      const mark = client.frames.length
      await say(client, `/fake-recall ${marker}`, 'h1')
      const recall = text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))
      expect(recall).toContain(`Standing rule ${marker}`)
      client.send({ type: 'session:end' })
      client.close()
    },
    60_000,
  )

  it('restarts an empty chat on the other engine, holds a prompt sent meanwhile and refuses the same engine', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    expect((await switchTo(client, 'codex', 'gpt-fake-mini')).restarted).toMatchObject({
      type: 'session:engine-switch-failed',
    })
    // A prompt sent right after the pick waits for the new engine.
    const from = client.frames.length
    client.send({ type: 'session:switch-engine', engine: 'claude', model: 'claude-sonnet-5-5' })
    await say(client, '/fake-note 77', 'e1')
    expect(await client.next((f) => f.type === 'session:restarted', 15_000, from)).toMatchObject({ engine: 'claude' })
    await after(client, from)((e) => e.type === 'assistant' && text(e) === 'noted: 77')
    expect(client.frames.slice(from).some((f) => f.type === 'session:error')).toBe(false)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('REAL121: a new ChatGPT chat whose engine reports no effort runs on the catalog default it shows', async () => {
    const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const lines = () => (fs.existsSync(rpcFile) ? fs.readFileSync(rpcFile, 'utf8').split('\n').filter(Boolean) : [])
    const working = runtimeMod.codexRuntime()
    // Like the real app-server: thread/start answers `reasoningEffort: null`, and
    // a turn without effort runs on a level of its own (here `low`).
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_UNREPORTED_EFFORT: 'low' }))
    try {
      // One chat per connection, as the other tests do.
      const turn = async (id: string) => {
        const client = await Client.open(port)
        const rpc = lines().length
        // Its own folder: a chat in the same folder reopens that folder's last thread.
        const created = await createChat(client, { engine: 'codex', cwd: `/work/real121-${id}` })
        const mark = client.frames.length
        await say(client, `hi ${id}`, id)
        const answer = text(await answerAfter(client, mark, `echo: hi ${id}`))
        const calls = lines()
          .slice(rpc)
          .map((l) => JSON.parse(l) as { method: string; effort: string | null; instructions: string | null })
        client.send({ type: 'session:end' })
        client.close()
        return { created, answer, calls }
      }
      // The catalog names `medium` for gpt-fake: shown, named and sent.
      const listed = await turn('r1')
      expect(listed.created).toMatchObject({ effort: 'medium' })
      expect(listed.calls.find((c) => c.method === 'thread/start')!.instructions).toContain(
        'with reasoning effort `medium`',
      )
      expect(listed.calls.filter((c) => c.method === 'turn/start').map((c) => c.effort)).toEqual(['medium'])
      expect(listed.answer).toContain('effort=medium]')
      // A catalog without a default: no level is shown and none is sent.
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(
        newRuntime({ FAKE_CODEX_UNREPORTED_EFFORT: 'low', FAKE_CODEX_NO_DEFAULT_EFFORT: '1' }),
      )
      const unlisted = await turn('r2')
      expect(unlisted.created).toMatchObject({ effort: null })
      expect(unlisted.calls.filter((c) => c.method === 'turn/start').map((c) => c.effort)).toEqual([null])
    } finally {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(working)
    }
  }, 60_000)
  it('keeps the chat on the leaving engine when the joining one fails to start (B1)', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'claude' })
    await say(client, '/fake-note 4217', 'f1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 4217', 15_000)
    const first = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    const working = runtimeMod.codexRuntime()
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_THREAD_START_FAIL: 'thread start refused' }))
    try {
      const failed = await switchTo(client, 'codex', 'gpt-fake')
      expect(failed.restarted).toMatchObject({ type: 'session:engine-switch-failed' })
      expect(failed.restarted.error).toContain('thread start refused')
      expect(client.frames.slice(failed.from).some((f) => f.type === 'session:restarted')).toBe(false)
    } finally {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(working)
    }
    // The Claude session still runs the chat, with its conversation as it was.
    const mark = client.frames.length
    await say(client, '/fake-recall 4217', 'f2')
    expect(text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))).toContain(
      'noted: 4217',
    )
    expect(
      client.frames.filter((f) => f.type === 'session:conversation-id').every((f) => f.conversationId === first),
    ).toBe(true)
    const { SESSIONS_BASE, sanitizeDirName } = await import('./session-settings')
    const sessionsDir = path.join(SESSIONS_BASE, 'tid-a-' + sanitizeDirName('/work/project'))
    const { readManifest } = await import('../conversation/manifest')
    // No conversation was made of this chat: the failed switch committed nothing.
    const made = fs
      .readdirSync(sessionsDir)
      .map((d) => readManifest(path.join(sessionsDir, d)))
      .filter((m) => m?.segments[0]?.nativeId === first)
    expect(made).toHaveLength(0)
    // And a later switch works.
    expect((await switchTo(client, 'codex', 'gpt-fake')).restarted).toMatchObject({ type: 'session:restarted' })
    client.send({ type: 'session:end' })
    client.close()
  }, 60_000)

  it('a second switch sent during the first waits and is refused; one conversation id (S3)', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'claude' })
    await say(client, '/fake-note 31', 'd1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 31', 15_000)
    const from = client.frames.length
    client.send({ type: 'session:switch-engine', engine: 'codex', model: 'gpt-fake' })
    client.send({ type: 'session:switch-engine', engine: 'codex', model: 'gpt-fake' })
    // A prompt sent in the same window reaches the joining engine.
    client.send({ type: 'session:submitText', data: '/fake-recall 31', submissionId: 'd2' })
    expect(await client.next((f) => f.type === 'session:restarted', 15_000, from)).toMatchObject({ engine: 'codex' })
    expect(await client.next((f) => f.type === 'session:engine-switch-failed', 15_000, from)).toMatchObject({
      error: 'This chat already runs on that engine',
    })
    const recall = await after(client, from)((e) => e.type === 'assistant' && text(e).startsWith('recall:'))
    expect(text(recall)).toContain('noted: 31')
    expect(client.frames.slice(from).filter((f) => f.type === 'session:restarted')).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 300))
    const ids = new Set(
      client.frames
        .slice(from)
        .filter((f) => f.type === 'session:conversation-id')
        .map((f) => f.conversationId),
    )
    expect(ids.size).toBe(1)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('carries a history far over 128 KiB whole, in Claude own transcript, with no hidden block (B2)', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    for (let i = 0; i < 3; i++) {
      const mark = client.frames.length
      await say(client, `bulk ${i} BULKMARK-${i} ${'ж'.repeat(30_000)}`, `b${i}`)
      await after(client, mark)((e) => text(e).startsWith(`echo: bulk ${i}`))
    }
    let mark = client.frames.length
    await say(client, 'the newest fact is OKAPI-3', 'b9')
    await after(client, mark)((e) => text(e).startsWith('echo: the newest fact is OKAPI-3'))

    const toClaude = await switchTo(client, 'claude', 'claude-sonnet-5-5')
    expect(toClaude.restarted).toMatchObject({ type: 'session:restarted', engine: 'claude' })
    // The conversation is Claude's own resumed session: nothing rides the first turn.
    expect(toClaude.restarted.engineSwitch.contextBytes).toBe(0)
    const id = (await client.next((f) => f.type === 'session:conversation-id', 15_000, toClaude.from)).conversationId
    const { SESSIONS_BASE, sanitizeDirName } = await import('./session-settings')
    const { unifiedLogPath } = await import('../conversation/conversation')
    const dir = path.join(SESSIONS_BASE, 'tid-a-' + sanitizeDirName('/work/project'), id)
    expect(fs.statSync(unifiedLogPath({ id, dir })).size).toBeGreaterThan(128 * 1024)

    mark = client.frames.length
    await say(client, '/fake-recall OKAPI-3', 'b10')
    expect(text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))).toContain(
      'OKAPI-3',
    )
    // The oldest bulk turn too, verbatim: no budget cut it.
    mark = client.frames.length
    await say(client, '/fake-recall BULKMARK-0', 'b11')
    const oldest = text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))
    expect(oldest).toContain('BULKMARK-0 ' + 'ж'.repeat(30_000))
    client.send({ type: 'session:end' })
    client.close()
  }, 90_000)

  it('a segment whose codex thread is gone continues on a new one with the whole conversation (S6)', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'claude' })
    await say(client, '/fake-note 9001', 'l1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 9001', 15_000)
    const first = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    const toGpt = await switchTo(client, 'codex', 'gpt-fake')
    const id = (
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId !== first, 15_000, toGpt.from)
    ).conversationId
    let mark = client.frames.length
    await say(client, 'hello codex', 'l2') // takes the first-turn history
    await after(client, mark)((e) => text(e).startsWith('echo: hello codex'))
    client.send({ type: 'session:end' })
    client.close()

    // The app-server goes and its threads with it.
    await runtimeMod.codexRuntime().close()
    fs.rmSync(path.join(state.home, 'codex-home', 'fake-state', 'threads'), { recursive: true, force: true })
    runtimeMod.setCodexRuntimeForTests(newRuntime())

    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', conversationId: id, protocolVersion: 1, cwd: '/work/project' })
    expect(await again.next((f) => f.type === 'session:created' || f.type === 'session:error', 15_000)).toMatchObject({
      type: 'session:created',
      engine: 'codex',
    })
    mark = again.frames.length
    await say(again, 'recall 9001', 'l3')
    expect(text(await after(again, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))).toContain(
      'noted: 9001',
    )
    again.send({ type: 'session:end' })
    again.close()
  }, 60_000)
})
