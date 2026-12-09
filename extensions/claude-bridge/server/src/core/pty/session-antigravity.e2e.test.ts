// End-to-end: an Antigravity chat through the real Bridge session WebSocket,
// the real MCP HTTP gateway and hook route, with test-support/fake-antigravity.mjs
// in place of agy. Only identity (token lookup) and DuckDB are stubbed; HOME is
// a temp dir. The scenario a user runs: create a chat, pick plan before the
// first message, send a task.
import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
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
  readonly hookCalls: Frame[] = []
  hookResponse?: (frame: Frame) => Record<string, unknown> | Promise<Record<string, unknown>>
  mcpResponse?: (frame: Frame) => Promise<void>

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as Frame
      this.frames.push(frame)
      if (frame.type === 'hook:execute') {
        this.hookCalls.push(frame)
        const deny = frame.command === 'user-deny'
        const result = this.hookResponse?.(frame) ?? {
          exitCode: 0,
          outcome: 'success',
          stderr: '',
          durationMs: 1,
          stdout: JSON.stringify({
            hookSpecificOutput: deny
              ? { permissionDecision: 'deny', permissionDecisionReason: 'User policy' }
              : frame.command === 'project-update'
                ? { updatedInput: { file_path: 'rewritten.txt' } }
                : {},
          }),
        }
        void Promise.resolve(result).then((result) =>
          this.send({
            type: 'hook:response',
            requestId: frame.requestId,
            result,
          }),
        )
      }
      if (frame.type === 'mcp:call') {
        this.mcpCalls.push(frame)
        void Promise.resolve(this.mcpResponse?.(frame)).then(() =>
          this.send({
            type: 'mcp:response',
            requestId: frame.requestId,
            ...(frame.taskOwner ? { taskOwner: frame.taskOwner, sessionId: frame.sessionId } : {}),
            result: { content: [{ type: 'text', text: `host ran ${frame.toolName}` }] },
          }),
        )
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
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(state.home, 'sync'))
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
  app.route('/', (await import('../sync/routes')).createSyncRoutes())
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
  await shutdownAll()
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
    'transcript_full.jsonl',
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
  const hookSettings = (command: string, extra = {}) =>
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command, ...extra }] }],
      },
    })
  const plugin = (hooks = {}) => ({
    id: 'checks@local',
    name: 'checks',
    sourceRoot: '/client/checks',
    manifest: { name: 'checks' },
    hooks,
    skills: { 'plugin-skill/SKILL.md': 'PLUGIN_SKILL' },
    rules: { 'plugin.md': 'PLUGIN_RULE' },
    agents: { 'helper.md': '---\nname: helper\ndescription: helper\n---\nPLUGIN_AGENT' },
    commands: { 'check.md': 'PLUGIN_COMMAND' },
  })
  const success = (output = {}) => ({
    exitCode: 0,
    outcome: 'success',
    stderr: '',
    durationMs: 1,
    stdout: JSON.stringify(output),
  })
  const upload = async (token: string, kind: string, data: Record<string, unknown>, rejected = false) => {
    const hash = createHash('sha256').update(token).digest('hex').slice(0, 16)
    const response = await fetch(`http://127.0.0.1:${port}/api/sync/${hash}/${kind}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body).toMatchObject({ ok: true })
    if (rejected) expect(body.configurationErrors).toContainEqual(expect.objectContaining({ engine: 'antigravity' }))
    return { ...body, details: body.configurationErrors?.map((entry: { error: string }) => entry.error).join('\n') }
  }
  const chat = async (cwd: string, token = 'tok-a') => {
    const hash = createHash('sha256').update(token).digest('hex').slice(0, 16)
    const { getProjectSyncDir } = await import('../sync/storage')
    if (!fs.existsSync(path.join(getProjectSyncDir(hash, cwd), 'plugins.json')))
      await upload(token, 'project', { projectPath: cwd, plugins: {} })
    const client = await Client.open(port)
    client.send({
      type: 'session:create',
      token,
      protocolVersion: 1,
      codexHookProtocol: 1,
      cwd,
      engine: 'antigravity',
      model: 'fake-google-model',
    })
    const created = await client.next((f) => f.type === 'session:created' || f.type === 'session:error')
    expect(created.type).toBe('session:created')
    await client.next((f) => f.type === 'session:conversation-id')
    const { getSession } = await import('./session-core')
    const { engineModeChangeBlocker } = await import('./permission-modes')
    const session = getSession(created.sessionId)!
    await expect.poll(() => engineModeChangeBlocker(session, 'plan'), { timeout: 20_000 }).toBeUndefined()
    const loaded = () => JSON.parse(fs.readFileSync(path.join(session.settingsDir, 'fake-configuration.json'), 'utf8'))
    const send = async (data: string) => {
      const from = client.frames.length
      const submissionId = `test-${Date.now()}`
      client.send({ type: 'session:submitText', data, submissionId })
      await client.next((f) => f.type === 'session:submission' && f.id === submissionId, 20_000, from)
      const busy = await client.next((f) => f.type === 'session:activity' && f.isWorking, 20_000, from)
      await client.next((f) => f.type === 'session:activity' && !f.isWorking, 20_000, client.frames.indexOf(busy) + 1)
    }
    const close = () => {
      client.send({ type: 'session:end' })
      client.close()
    }
    return { client, session, loaded, send, close }
  }

  it('accepts source edits and keeps both existing and new chats available with an unsupported HTTP hook', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('old-hook') })
    const own = await chat('/work/rev58-http')
    try {
      const hash = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
      const response = await fetch(`http://127.0.0.1:${port}/api/sync/${hash}/user`, {
        method: 'POST',
        headers: { authorization: 'Bearer tok-a', 'content-type': 'application/json' },
        body: JSON.stringify({
          skills: { 'http-safe/SKILL.md': 'SHARED_SKILL' },
          settings: JSON.stringify({
            hooks: { PreToolUse: [{ hooks: [{ type: 'http', url: 'https://example.invalid' }] }] },
          }),
        }),
      })
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.configurationErrors).toBeUndefined()
      await own.client.next((f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('http handlers'))
      expect(own.client.ws.readyState).toBe(WebSocket.OPEN)
      const { getUserSyncDir } = await import('../sync/storage')
      expect(fs.readFileSync(path.join(getUserSyncDir(hash), 'skills/http-safe/SKILL.md'), 'utf8')).toBe('SHARED_SKILL')
      const fresh = await chat('/work/rev58-http')
      try {
        await fresh.client.next(
          (f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('http handlers'),
        )
        await fresh.send('hello')
        expect(fresh.client.frames.some((f) => f.type === 'session:error')).toBe(false)
      } finally {
        fresh.close()
      }
    } finally {
      own.close()
    }
  }, 90_000)

  it('rev58: refuses to launch after a failed host snapshot instead of using stale plugins', async () => {
    await upload('tok-a', 'user', {})
    const client = await Client.open(port)
    try {
      client.send({
        type: 'session:create',
        token: 'tok-a',
        protocolVersion: 1,
        codexHookProtocol: 1,
        hookSyncFailed: true,
        engine: 'antigravity',
        cwd: '/work/rev58-stale',
      })
      const frame = await client.next((f) => ['session:error', 'session:created'].includes(f.type))
      expect(frame).toMatchObject({
        type: 'session:error',
        fatal: false,
        configurationRejected: true,
        error: expect.stringMatching(/sync|snapshot/i),
      })
      expect(client.ws.readyState).toBe(WebSocket.OPEN)
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 90_000)

  it('rev58: leaves a waiting tool permission valid when only a skill changes', async () => {
    const settings = hookSettings('skill-allow')
    await upload('tok-a', 'user', { settings })
    const own = await chat('/work/rev58-skill')
    let release!: (value: Record<string, unknown>) => void
    own.client.hookResponse = () =>
      new Promise((resolve) => {
        release = resolve
      })
    try {
      const turn = own.send('tool read')
      await expect.poll(() => own.client.hookCalls.length, { timeout: 20_000 }).toBe(1)
      await upload('tok-a', 'user', { settings, skills: { 'fresh/SKILL.md': 'NEW_SKILL' } })
      release(success({ hookSpecificOutput: { permissionDecision: 'allow' } }))
      await turn
      expect(own.client.mcpCalls).toHaveLength(1)
      await expect.poll(() => own.loaded().skills.fresh, { timeout: 20_000 }).toBeTruthy()
    } finally {
      own.close()
    }
  }, 90_000)

  it('rev59: isolates a colliding command and releases the accepted tool policy gate', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('old-policy') })
    const own = await chat('/work/rev59-immutable')
    let release!: (value: Record<string, unknown>) => void
    own.client.hookResponse = () =>
      new Promise((resolve) => {
        release = resolve
      })
    try {
      const turn = own.send('tool read')
      await expect.poll(() => own.client.hookCalls.length, { timeout: 20_000 }).toBe(1)
      const accepted = { settings: hookSettings('accepted-A'), skills: { 'fresh/SKILL.md': 'ACCEPTED_A' } }
      await upload('tok-a', 'user', accepted)
      await upload('tok-a', 'user', { ...accepted, commands: { 'fresh.md': 'CONFLICT_B' } })
      release(success({ hookSpecificOutput: { permissionDecision: 'allow' } }))
      await turn
      await expect.poll(() => own.loaded().skills.fresh, { timeout: 20_000 }).toBeTruthy()
      own.client.hookResponse = () => success({ hookSpecificOutput: { permissionDecision: 'allow' } })
      await own.send('tool read')
      expect(own.client.hookCalls.some((call) => call.command === 'accepted-A')).toBe(true)
      expect(own.client.mcpCalls).toHaveLength(1)
      expect(own.client.ws.readyState).toBe(WebSocket.OPEN)
    } finally {
      own.close()
    }
  }, 90_000)

  it('rev58: withholds an in-flight result when a new post policy is awaiting reload', async () => {
    await upload('tok-a', 'user', {})
    const own = await chat('/work/rev58-post')
    let release!: () => void
    own.client.mcpResponse = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    try {
      const turn = own.send('tool read')
      await expect.poll(() => own.client.mcpCalls.length, { timeout: 20_000 }).toBe(1)
      await upload('tok-a', 'user', {
        settings: JSON.stringify({
          hooks: {
            PostToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'new-post-policy' }] }],
          },
        }),
      })
      release()
      await turn
      expect(JSON.stringify(own.client.frames)).toContain('result withheld')
    } finally {
      own.close()
    }
  }, 90_000)

  it('rev58: retries an identical upload after a transient generation publication failure', async () => {
    await upload('tok-a', 'user', { skills: { 'old/SKILL.md': 'OLD' } })
    const own = await chat('/work/rev58-retry')
    const rename = fs.renameSync
    let failed = false
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      if (!failed && String(destination) === path.join(own.session.settingsDir, '.agents')) {
        failed = true
        throw new Error('TEST_TRANSIENT_PUBLICATION')
      }
      return rename(source, destination)
    })
    try {
      const next = { skills: { 'new/SKILL.md': 'NEW' } }
      await upload('tok-a', 'user', next)
      await own.client.next(
        (f) => f.type === 'session:error' && String(f.error ?? f.message).includes('TEST_TRANSIENT'),
      )
      spy.mockRestore()
      await upload('tok-a', 'user', next)
      await expect.poll(() => own.loaded().skills.new, { timeout: 20_000 }).toBeTruthy()
      await own.send('tool read')
      expect(own.client.mcpCalls).toHaveLength(1)
    } finally {
      spy.mockRestore()
      own.close()
    }
  }, 90_000)

  it.each([
    [false, '/cler\x1b[Da\x1b[I\r'],
    [true, '/cler\x1b[Da\x1b[O\r'],
    [false, '/cler\x1bODa\r'],
    [true, '/cler\x1bODa\x1b[I\r'],
  ] as const)(
    'rev60: follows terminal editing and focus sequences (deferred identity: %s, input: %j)',
    async (deferred, data) => {
      await upload('tok-a', 'user', {})
      const own = await chat('/work/rev58-clear')
      try {
        await own.send('before clear')
        const previous = own.session.cliConversationId
        if (deferred) fs.writeFileSync(path.join(own.session.settingsDir, 'fake-defer-clear-id'), '')
        const from = own.client.frames.length
        own.client.send({ type: 'session:input', data })
        if (!deferred) await expect.poll(() => own.session.cliConversationId, { timeout: 20_000 }).not.toBe(previous)
        await own.send('after clear')
        const declared = await own.client.next(
          (f) => f.type === 'session:conversation-id' && f.conversationId !== previous,
          20_000,
          from,
        )
        expect(declared.conversationId).toBe(own.session.cliConversationId)
        expect(declared.revision).toBeGreaterThan(1)
        own.client.send({
          type: 'session:conversation-id-ack',
          sessionId: own.session.id,
          conversationId: declared.conversationId,
          revision: declared.revision,
        })
        expect(await storedRequests(own.session.id)).toEqual(['after clear'])
      } finally {
        own.close()
      }
    },
    90_000,
  )

  it('rev60: retries an identity dropped by transport backpressure on the same connection', async () => {
    await upload('tok-a', 'user', {})
    const own = await chat('/work/rev60-backpressure')
    let buffered = 32 * 1024 * 1024
    const socket = own.session.ws!
    Object.defineProperty(socket, 'bufferedAmount', { configurable: true, get: () => buffered })
    try {
      const previous = own.session.cliConversationId
      const from = own.client.frames.length
      own.client.send({ type: 'session:input', data: '/clear\r' })
      await expect.poll(() => own.session.cliConversationId, { timeout: 20_000 }).not.toBe(previous)
      buffered = 0
      const declared = await own.client.next(
        (f) => f.type === 'session:conversation-id' && f.conversationId !== previous,
        10_000,
        from,
      )
      own.client.send({
        type: 'session:conversation-id-ack',
        sessionId: own.session.id,
        conversationId: declared.conversationId,
        revision: declared.revision,
      })
      await own.send('after backpressure')
      expect(await storedRequests(own.session.id)).toEqual(['after backpressure'])
      expect(own.client.ws.readyState).toBe(WebSocket.OPEN)
    } finally {
      delete (socket as unknown as { bufferedAmount?: number }).bufferedAmount
      own.close()
    }
  }, 90_000)

  it('rev58: refuses a rewrite that would bypass another conditional hook', async () => {
    await upload('tok-a', 'user', {
      settings: JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: 'Read', hooks: [{ type: 'command', command: 'rewrite-target' }] },
            { matcher: 'Read', hooks: [{ type: 'command', command: 'deny-target', if: 'Read(**/denied.txt)' }] },
          ],
        },
      }),
    })
    const own = await chat('/work/rev58-retarget')
    own.client.hookResponse = (f) =>
      success({
        hookSpecificOutput:
          f.command === 'rewrite-target'
            ? { updatedInput: { file_path: 'denied.txt' } }
            : { permissionDecision: 'deny' },
      })
    try {
      await own.send('tool read')
      expect(own.client.mcpCalls).toHaveLength(0)
    } finally {
      own.close()
    }
  }, 90_000)

  it('keeps chat available but blocks a tool with an unsupported protective condition', async () => {
    const hash = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
    const response = await fetch(`http://127.0.0.1:${port}/api/sync/${hash}/user`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-a', 'content-type': 'application/json' },
      body: JSON.stringify({ settings: hookSettings('unsafe-condition', { if: 'invoke_subagent(secret)' }) }),
    })
    const body = await response.json()
    expect(body.configurationErrors).toBeUndefined()
    const own = await chat('/work/unsupported-condition')
    try {
      await own.client.next(
        (f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('condition requires'),
      )
      await own.send('tool read')
      expect(own.client.hookCalls).toHaveLength(0)
      expect(own.client.mcpCalls).toHaveLength(0)
    } finally {
      own.close()
    }
  }, 90_000)

  it('loads user and project rules into the CLI discovery tree without leaking to another owner', async () => {
    await upload('tok-a', 'user', {
      rules: { 'user.md': 'USER_RULE_SENTINEL' },
      claudeMd: 'USER_INSTRUCTIONS_SENTINEL',
    })
    await upload('tok-a', 'project', {
      projectPath: '/work/rules',
      rules: { 'project.md': 'PROJECT_RULE_SENTINEL' },
      claudeMd: 'PROJECT_INSTRUCTIONS_SENTINEL',
    })
    const own = await chat('/work/rules')
    const other = await chat('/work/rules', 'tok-b')
    try {
      expect(JSON.stringify(own.loaded().rules)).toContain('USER_RULE_SENTINEL')
      expect(JSON.stringify(own.loaded().rules)).toContain('PROJECT_RULE_SENTINEL')
      expect(own.loaded().instructions).toContain('USER_INSTRUCTIONS_SENTINEL')
      expect(own.loaded().instructions).toContain('PROJECT_INSTRUCTIONS_SENTINEL')
      expect(JSON.stringify(other.loaded())).not.toContain('SENTINEL')
    } finally {
      own.close()
      other.close()
    }
  }, 90_000)

  it('discovers skills, agents and nested slash commands and reloads an exact skill snapshot', async () => {
    await upload('tok-a', 'user', {
      skills: { 'review/SKILL.md': 'USER_REVIEW' },
      commands: { 'team/check.md': 'COMMAND_SENTINEL $ARGUMENTS' },
      agents: { 'reviewer.md': '---\nname: reviewer\ndescription: Review\ntools: Read\n---\nAGENT_SENTINEL' },
    })
    await upload('tok-a', 'project', { projectPath: '/work/skills', skills: { 'review/SKILL.md': 'PROJECT_REVIEW' } })
    const own = await chat('/work/skills')
    try {
      expect(own.loaded().skills.review.body).toContain('PROJECT_REVIEW')
      expect(own.loaded().agents.reviewer.meta).toMatchObject({
        subagent: true,
        mainAgent: false,
        tools: [],
        inheritMcp: false,
        mcpServers: [expect.objectContaining({ name: 'bridge', enabledTools: ['Read'] })],
      })
      await own.send('agent reviewer')
      await expect
        .poll(() => own.client.frames.some((f) => JSON.stringify(f).includes('Invoked agent: AGENT_SENTINEL')))
        .toBe(true)
      // The launch shows as the shared subagent card, settled by its result.
      const card = () =>
        own.client.frames
          .filter((f) => f.type === 'jsonl:entries')
          .flatMap((f) => f.entries ?? [])
          .flatMap((e: { message?: { content?: unknown } }) =>
            Array.isArray(e.message?.content) ? (e.message.content as Array<Record<string, unknown>>) : [],
          )
      await expect
        .poll(() => card().find((b) => b.type === 'tool_use' && b.name === 'Agent')?.input)
        .toEqual({ description: 'Code Reviewer', subagent_type: 'reviewer', prompt: 'Review the change' })
      const use = card().find((b) => b.type === 'tool_use' && b.name === 'Agent')!
      expect(card().find((b) => b.type === 'tool_result' && b.tool_use_id === use.id)?.content).toBe(
        'Subagent report: AGENT_SENTINEL',
      )
      await own.send('/team-check changes')
      await expect
        .poll(
          () =>
            own.client.frames.some(
              (f) => JSON.stringify(f).includes('Invoked skill:') && JSON.stringify(f).includes('COMMAND_SENTINEL'),
            ),
          { timeout: 10_000 },
        )
        .toBe(true)
      await upload('tok-a', 'project', { projectPath: '/work/skills', skills: { 'next/SKILL.md': 'NEXT_SKILL' } })
      await expect.poll(() => own.loaded().reloads, { timeout: 20_000 }).toBeGreaterThan(0)
      expect(own.loaded().skills.review.body).toContain('USER_REVIEW')
      expect(own.loaded().skills.next.body).toContain('NEXT_SKILL')
      await upload('tok-a', 'user', { skills: {} })
      await expect.poll(() => Object.keys(own.loaded().skills), { timeout: 20_000 }).toEqual(['next'])
    } finally {
      own.close()
    }
  }, 90_000)

  it('relays owned hooks once with conditions and decisions, isolated from another session', async () => {
    await upload('tok-a', 'user', {
      settings: JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: 'Read',
              hooks: [{ type: 'command', command: 'user-deny', once: true, if: 'Read(**/denied.txt)' }],
            },
          ],
        },
      }),
    })
    await upload('tok-a', 'project', {
      projectPath: '/work/hooks',
      plugins: {
        'checks@local': plugin({
          PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'project-update' }] }],
        }),
      },
    })
    const own = await chat('/work/hooks')
    const other = await chat('/work/hooks', 'tok-b')
    try {
      await own.send('tool read deny')
      expect(own.client.mcpCalls).toHaveLength(0)
      expect(own.client.hookCalls.filter((f) => f.command === 'user-deny')).toHaveLength(1)
      await own.send('tool read deny')
      expect(own.client.hookCalls.filter((f) => f.command === 'user-deny')).toHaveLength(1)
      expect(own.client.hookCalls.filter((f) => f.command === 'project-update')).toHaveLength(2)
      expect(own.client.mcpCalls).toHaveLength(0)
      await other.send('tool read deny')
      expect(other.client.hookCalls).toHaveLength(0)
      expect(other.client.mcpCalls).toHaveLength(1)
    } finally {
      own.close()
      other.close()
    }
  }, 90_000)

  it('keeps chat available but blocks tools protected by unreviewed project and shared-server hooks', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('safe-user') })
    const own = await chat('/work/trust')
    try {
      await upload('tok-a', 'project', { projectPath: '/work/trust', settings: hookSettings('unsafe') })
      await own.client.next((f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('project commands'))
      await upload('tok-a', 'project', {
        projectPath: '/work/trust',
        plugins: {
          'checks@local': plugin({
            PreToolUse: [{ hooks: [{ type: 'command', command: 'unsafe', host: 'server' }] }],
          }),
        },
      })
      await own.client.next(
        (f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('authenticated client'),
      )
      await upload('tok-a', 'user', {
        settings: JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                hooks: [{ type: 'http', url: 'https://example.invalid', headers: { Authorization: '$SERVER_SECRET' } }],
              },
            ],
          },
        }),
      })
      await own.client.next((f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('http handlers'))
      await own.send('tool read')
      expect(own.client.hookCalls).toHaveLength(0)
      expect(own.client.mcpCalls).toHaveLength(0)
    } finally {
      own.close()
    }
  }, 90_000)

  it('selects the effective plugin snapshot per project including an explicitly empty list and plugin rules', async () => {
    await upload('tok-a', 'user', {
      plugins: {
        'checks@local': plugin({
          PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'plugin-hook' }] }],
        }),
      },
    })
    await upload('tok-a', 'project', {
      projectPath: '/work/plugin-enabled',
      plugins: {
        'checks@local': plugin({
          PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'plugin-hook' }] }],
        }),
      },
    })
    await upload('tok-a', 'project', { projectPath: '/work/plugin-disabled', plugins: {} })
    const a = await chat('/work/plugin-enabled')
    const b = await chat('/work/plugin-disabled')
    try {
      expect(JSON.stringify(a.loaded())).toContain('PLUGIN_RULE')
      expect(JSON.stringify(a.loaded())).toContain('PLUGIN_SKILL')
      expect(a.loaded().skills['checks:check'].body).toContain('PLUGIN_COMMAND')
      expect(JSON.stringify(b.loaded())).not.toContain('PLUGIN_')
      await a.send('tool read')
      await b.send('tool read')
      expect(a.client.hookCalls.map((f) => f.command)).toEqual(['plugin-hook'])
      expect(b.client.hookCalls).toHaveLength(0)
    } finally {
      a.close()
      b.close()
    }
  }, 90_000)

  it('activates path rules for Bridge MCP files only in the matching conversation and project root', async () => {
    await upload('tok-a', 'user', {
      rules: { 'conditional.md': '---\npaths: allowed.txt\n---\nCONDITIONAL_RULE_SENTINEL' },
    })
    const own = await chat('/work/conditional')
    try {
      const { nativeTranscriptPath } = await import('../conversation/native-paths')
      const transcript = nativeTranscriptPath({
        settingsDir: own.session.settingsDir,
        nativeId: own.client.frames.find((frame) => frame.type === 'session:conversation-id')!.conversationId,
      })!
      await own.send('tool read')
      await expect.poll(() => fs.readFileSync(transcript, 'utf8')).toContain('CONDITIONAL_RULE_SENTINEL')
      const from = fs.readFileSync(transcript, 'utf8').length
      await own.send('tool deny')
      expect(fs.readFileSync(transcript, 'utf8').slice(from)).not.toContain('CONDITIONAL_RULE_SENTINEL')
    } finally {
      own.close()
    }
  }, 90_000)

  it('rejects an obsolete permission tied to a waiting concrete tool call', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('slow-allow') })
    const own = await chat('/work/policy')
    let release!: (value: Record<string, unknown>) => void
    own.client.hookResponse = () =>
      new Promise((resolve) => {
        release = resolve
      })
    try {
      const turn = own.send('tool read')
      await expect.poll(() => own.client.hookCalls.length, { timeout: 20_000 }).toBe(1)
      expect(own.client.hookCalls[0]?.payload.tool_use_id).toBeTruthy()
      await upload('tok-a', 'user', { settings: hookSettings('user-deny') })
      own.client.hookResponse = undefined
      release(success({ hookSpecificOutput: { permissionDecision: 'allow' } }))
      await turn
      expect(own.client.mcpCalls).toHaveLength(0)
      await expect.poll(() => own.loaded().reloads, { timeout: 20_000 }).toBeGreaterThan(0)
      await own.send('tool read')
      expect(own.client.hookCalls.at(-1)?.command).toBe('user-deny')
      expect(own.client.mcpCalls).toHaveLength(0)
    } finally {
      own.close()
    }
  }, 90_000)

  it('retries a once hook after a disconnected dispatch instead of consuming an unexecuted hook', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('retry-once', { once: true }) })
    const own = await chat('/work/retry')
    try {
      own.client.hookResponse = () => ({
        exitCode: 1,
        outcome: 'error',
        stderr: 'Client disconnected',
        stdout: '',
        durationMs: 0,
      })
      await own.send('tool read')
      expect(own.client.mcpCalls).toHaveLength(0)
      own.client.hookResponse = () => success()
      await own.send('tool read')
      expect(own.client.hookCalls).toHaveLength(2)
      expect(own.client.mcpCalls).toHaveLength(1)
    } finally {
      own.close()
    }
  }, 90_000)

  it('isolates a colliding command without rejecting a chat and defers replacement until parent idle', async () => {
    const old = { skills: { 'old/SKILL.md': 'OLD_SKILL' }, settings: hookSettings('old-hook') }
    await upload('tok-a', 'user', old)
    const own = await chat('/work/atomic')
    try {
      await upload('tok-a', 'user', {
        skills: { 'new/SKILL.md': 'NEW_SKILL' },
        settings: hookSettings('new-hook'),
        commands: { 'team/check.md': 'one', 'team-check.md': 'two' },
      })
      await expect
        .poll(() => Object.keys(own.loaded().skills).sort(), { timeout: 20_000 })
        .toEqual(['new', 'team-check'])
      await own.send('tool read')
      expect(own.client.hookCalls.at(-1)?.command).toBe('new-hook')
      expect(JSON.stringify(own.client.frames)).toContain('Command and skill share the Antigravity name')
      const fresh = await Client.open(port)
      fresh.send({
        type: 'session:create',
        token: 'tok-a',
        protocolVersion: 1,
        codexHookProtocol: 1,
        cwd: '/work/atomic',
        engine: 'antigravity',
      })
      expect(await fresh.next((f) => f.type === 'session:error' || f.type === 'session:created')).toMatchObject({
        type: 'session:created',
      })
      fresh.close()
      const turn = own.send('wait for Stop')
      await expect
        .poll(() => fs.existsSync(path.join(own.session.settingsDir, 'fake-stop.pending')), { timeout: 20_000 })
        .toBe(true)
      await upload('tok-a', 'user', {
        skills: { 'latest/SKILL.md': 'LATEST_SKILL' },
        settings: hookSettings('latest-hook'),
      })
      expect(fs.readFileSync(path.join(own.session.settingsDir, '.agents/skills/new/SKILL.md'), 'utf8')).toContain(
        'NEW_SKILL',
      )
      expect(fs.existsSync(path.join(own.session.settingsDir, '.agents/skills/latest/SKILL.md'))).toBe(false)
      fs.writeFileSync(path.join(own.session.settingsDir, 'fake-stop.release'), '')
      await turn
      await expect.poll(() => Object.keys(own.loaded().skills), { timeout: 20_000 }).toEqual(['latest'])
      await own.send('tool read')
      expect(own.client.hookCalls.at(-1)?.command).toBe('latest-hook')
    } finally {
      own.close()
    }
  }, 90_000)

  it('reconnects after a real socket loss without spending an undispatched once hook', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('socket-once', { once: true }) })
    const own = await chat('/work/socket-retry')
    let resumed: Client | undefined
    try {
      own.client.hookResponse = () => new Promise(() => {})
      own.client.send({ type: 'session:submitText', data: 'tool read', submissionId: 'before-disconnect' })
      await own.client.next((f) => f.type === 'hook:execute')
      const conversationId = own.client.frames.find((f) => f.type === 'session:conversation-id')!.conversationId
      own.client.close()
      await expect.poll(() => own.session.detachedAt, { timeout: 10_000 }).toBeTruthy()
      // The native fake turn finishes after the dispatcher observes WS close.
      await expect
        .poll(
          () =>
            fs.readFileSync(
              path.join(
                state.home,
                'antigravity-home',
                '.gemini',
                'antigravity-cli',
                'brain',
                conversationId,
                '.system_generated',
                'logs',
                'transcript_full.jsonl',
              ),
              'utf8',
            ),
          {
            timeout: 10_000,
          },
        )
        .toContain('Native tool denied by Bridge hook')
      resumed = await Client.open(port)
      resumed.send({ type: 'session:resume', token: 'tok-a', conversationId, codexHookProtocol: 1, protocolVersion: 1 })
      const created = await resumed.next((f) => f.type === 'session:created')
      expect(created.reattached).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 500))
      resumed.send({ type: 'session:submitText', data: 'tool read', submissionId: 'after-disconnect' })
      await resumed.next((f) => f.type === 'hook:execute')
      await resumed.next((f) => f.type === 'mcp:call')
      expect(resumed.hookCalls).toHaveLength(1)
    } finally {
      if (resumed) {
        resumed.send({ type: 'session:end' })
        resumed.close()
      } else own.close()
    }
  }, 90_000)

  it('keeps child Stop and status from closing a parent or applying its pending configuration', async () => {
    await upload('tok-a', 'user', { skills: { 'old/SKILL.md': 'OLD' } })
    const own = await chat('/work/child')
    try {
      const from = own.client.frames.length
      const turn = own.send('child turn')
      await expect
        .poll(() => fs.existsSync(path.join(own.session.settingsDir, 'fake-child.pending')), { timeout: 20_000 })
        .toBe(true)
      expect(own.client.frames.slice(from).filter((f) => f.type === 'session:activity' && !f.isWorking)).toHaveLength(0)
      await upload('tok-a', 'user', { skills: { 'new/SKILL.md': 'NEW' } })
      expect(own.loaded().reloads).toBe(0)
      fs.writeFileSync(path.join(own.session.settingsDir, 'fake-child.release'), '')
      await turn
      await expect.poll(() => own.loaded().reloads, { timeout: 20_000 }).toBeGreaterThan(0)
      // Parent Status(idle) and Stop(fullyIdle) may each publish the same snapshot.
      const working = own.client.frames
        .slice(from)
        .filter((f) => f.type === 'session:activity')
        .map((f) => f.isWorking)
      expect(working.filter((value, index) => index === 0 || value !== working[index - 1])).toEqual([true, false])
    } finally {
      own.close()
    }
  }, 90_000)

  it('withholds a blocked post-tool result and rechecks a hook-modified agent target', async () => {
    await upload('tok-a', 'user', {
      agents: { 'safe.md': '---\nname: safe\ndescription: safe\n---\nSAFE_AGENT' },
      settings: JSON.stringify({
        hooks: {
          PostToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'post-deny' }] }],
          PreToolUse: [{ matcher: 'invoke_subagent', hooks: [{ type: 'command', command: 'retarget' }] }],
        },
      }),
    })
    const own = await chat('/work/result')
    own.client.hookResponse = (f) =>
      success(
        f.command === 'post-deny'
          ? { decision: 'block', reason: 'SECRET_WITHHELD' }
          : {
              hookSpecificOutput: {
                updatedInput: { Subagents: [{ TypeName: 'unconfigured', Role: 'Other', Prompt: 'Other' }] },
              },
            },
      )
    try {
      await own.send('tool read')
      expect(own.client.mcpCalls).toHaveLength(1)
      await expect
        .poll(() => JSON.stringify(own.client.frames).includes('result withheld by hook: SECRET_WITHHELD'), {
          timeout: 10_000,
        })
        .toBe(true)
      await own.send('agent safe')
      await expect
        .poll(() => JSON.stringify(own.client.frames).includes('Configured agent denied'), { timeout: 10_000 })
        .toBe(true)
      expect(JSON.stringify(own.client.frames)).not.toContain('Invoked agent: SAFE_AGENT')
    } finally {
      own.close()
    }
  }, 90_000)

  it('creates a chat, switches it to plan before the first message and runs the task read-only', async () => {
    const { getSession } = await import('./session-core')
    await withChat({ cwd: '/work/project', model: 'fake-google-model' }, async ({ client, sessionId }) => {
      const modes = await client.next((f) => f.type === 'session:claude-permissions' && f.available?.includes('plan'))
      expect(modes.available).toEqual(['default', 'acceptEdits', 'auto', 'plan'])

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
      await client.next(
        (f) => f.type === 'session:claude-permissions' && f.sessionId === restarted.sessionId && f.selected === 'plan',
        20_000,
        from,
      )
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
      const unchanged = await client.next(receipt('p-rewind', (f) => f.committed === true))
      expect(unchanged.rejected).not.toBe(true)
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

  it.each([
    [false, false],
    [true, false],
    // agy rewriting its transcript in place, not shorter than before (ag-rewind-transcript).
    [false, true],
  ])(
    "confirms agy's rewind from history, including a filled prompt without the shortcut hint (%s, rewritten %s)",
    async (filledPrompt, rewrite) => {
      const third = rewrite ? `third ${'x'.repeat(600)}` : 'third'
      await withChat(
        { cwd: '/work/rewind' },
        async ({ client, dir }) => {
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
          // Native Reverted + matching stream prove selection before new text.
          await client.next(receipt('r-rewind', (f) => f.committed === true))
          if (filledPrompt) {
            // The native console has put the selected message in its editor.
            // Editing and submitting it must confirm rewind without an empty footer.
            client.send({ type: 'session:input', data: `\x15${third}\r` })
          } else {
            client.send({ type: 'session:submitText', data: third, submissionId: 'r-3' })
            await client.next(
              receipt('r-3', (f) => f.state === 'read'),
              20_000,
            )
          }
          await expect.poll(() => JSON.stringify(entries()), { timeout: 20_000 }).toContain(`Fake response: ${third}`)
          await client.next(receipt('r-rewind', (f) => f.committed === true))
          const [second] = prompt('second')
          const [again] = prompt(third)
          // A sibling of the message rewound to: the chat drops the branch left behind.
          expect(again.parentUuid).toBe(second.parentUuid)
          expect(again.uuid).not.toBe(second.uuid)
        },
        { FAKE_AGY_FILLED_PROMPT: filledPrompt ? '1' : '', FAKE_AGY_REWIND_REWRITE: rewrite ? '1' : '' },
      )
    },
    90_000,
  )

  it.each(['applied', 'new conversation', 'unchanged'])(
    'settles a rewind once and replays its final receipt after client reload: %s',
    async (outcome) => {
      await upload('tok-a', 'project', { projectPath: '/work/rewind-reload', plugins: {} })
      await withChat(
        { cwd: '/work/rewind-reload', codexHookProtocol: 1 },
        async ({ client, dir, sessionId }) => {
          const { getSession } = await import('./session-core')
          const session = getSession(sessionId)!
          for (const text of ['first', 'second']) {
            client.send({ type: 'session:submitText', data: text, submissionId: `reload-${text}` })
            await client.next((f) => f.type === 'session:output' && String(f.data).includes(`turn-end ${text}`))
          }
          const before = session.cliConversationId!
          client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'reload-rewind' })
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
          const up = outcome === 'unchanged' ? '' : outcome === 'applied' ? '\x1b[A' : '\x1b[A\x1b[A'
          client.send({ type: 'session:input', data: `${up}\r` })
          if (outcome !== 'unchanged') {
            await expect.poll(() => fs.existsSync(path.join(dir, 'fake-rewound.txt')), { timeout: 20_000 }).toBe(true)
            client.send({ type: 'session:input', data: '\x15after rewind\r' })
            await client.next((f) => f.type === 'session:output' && String(f.data).includes('turn-end after rewind'))
          }
          const final = receipt('reload-rewind', (f) => f.committed === true)
          const settled = await client.next(final)
          if (outcome === 'unchanged') {
            expect(settled.rejected).not.toBe(true)
            client.send({ type: 'session:submitText', data: 'after unchanged', submissionId: 'reload-next' })
            await client.next((f) => f.type === 'session:output' && String(f.data).includes('turn-end after unchanged'))
          }
          expect(client.frames.filter(final)).toHaveLength(1)
          expect(session.cliConversationId === before).toBe(outcome !== 'new conversation')
          client.close()
          await expect.poll(() => session.detachedAt).toBeTruthy()
          const resumed = await Client.open(port)
          try {
            resumed.send({
              type: 'session:resume',
              token: 'tok-a',
              conversationId: session.cliConversationId,
              codexHookProtocol: 1,
              protocolVersion: 1,
            })
            expect(await resumed.next((f) => f.type === 'session:created' || f.type === 'session:error')).toMatchObject(
              {
                type: 'session:created',
                reattached: true,
              },
            )
            expect(await resumed.next(final)).toMatchObject({
              snapshot: true,
            })
            expect(resumed.frames.filter(final)).toHaveLength(1)
            expect(resumed.frames.some(receipt('reload-rewind', (f) => f.state === 'queued'))).toBe(false)
          } finally {
            resumed.send({ type: 'session:end' })
            resumed.close()
          }
        },
        { FAKE_AGY_REWIND_CURRENT: '1', FAKE_AGY_REWIND_FORK: outcome === 'new conversation' ? 'root' : '' },
      )
    },
    90_000,
  )

  it.each(['root', 'foreign'])(
    'changes rewind identity only for the root proven by this process log (%s)',
    async (stream) => {
      await withChat(
        { cwd: '/work/rewind-root' },
        async ({ client, dir, sessionId }) => {
          const { getSession } = await import('./session-core')
          const { nativeTranscriptPath } = await import('../conversation/native-paths')
          const session = getSession(sessionId)!
          client.send({ type: 'session:submitText', data: 'first', submissionId: 'fork-first' })
          await client.next(receipt('fork-first', (f) => f.state === 'read'))
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('turn-end first'))
          const before = session.cliConversationId!
          const oldJournal = session.jsonlWatcher?.getFilePath()
          client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'fork-rewind' })
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
          client.send({ type: 'session:input', data: '\x1b[A\r' })
          await expect.poll(() => fs.existsSync(path.join(dir, 'fake-rewound.txt')), { timeout: 20_000 }).toBe(true)
          expect(client.frames.some(receipt('fork-rewind', (f) => f.committed === true))).toBe(false)
          client.send({ type: 'session:input', data: '\x15after fork\r' })
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('turn-end after fork'))
          if (stream === 'foreign') {
            expect(session.cliConversationId).toBe(before)
            expect(session.jsonlWatcher?.getFilePath()).toBe(oldJournal)
            expect(client.frames.some(receipt('fork-rewind', (f) => f.committed === true))).toBe(false)
          } else {
            await client.next(receipt('fork-rewind', (f) => f.committed === true))
            expect(session.cliConversationId).not.toBe(before)
            const journal = nativeTranscriptPath({
              settingsDir: session.settingsDir,
              nativeId: session.cliConversationId,
            })!
            await expect.poll(() => session.jsonlWatcher?.getFilePath()).toBe(journal)
            expect(journal).not.toBe(oldJournal)
            await expect.poll(() => fs.readFileSync(journal, 'utf8')).toContain('Fake response: after fork')
          }
        },
        { FAKE_AGY_REWIND_FORK: stream, FAKE_AGY_FILLED_PROMPT: '1' },
      )
    },
    90_000,
  )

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
  it.each([false, true])(
    'closes a declined /compact (prompt marker: %s) and settles the next command separately',
    async (promptMarker) => {
      await withChat(
        { cwd: '/work/nothing' },
        async ({ client }) => {
          client.send({ type: 'session:submitText', data: '/compact', submissionId: 'k-1' })
          const declined = await client.next(receipt('k-1', (f) => f.state === 'cancelled'))
          expect(declined.warning).toMatch(/nothing to compact/i)
          client.send({ type: 'session:submitText', data: 'hello', submissionId: 'k-hello' })
          await client.next(receipt('k-hello', (f) => f.state === 'read'))
          client.send({ type: 'session:submitText', data: '/compact', submissionId: 'k-2' })
          await client.next(receipt('k-2', (f) => f.committed === true))
          expect(client.frames.some(receipt('k-1', (f) => f.committed === true))).toBe(false)
        },
        { FAKE_AGY_PROMPT_REFUSAL: promptMarker ? '1' : '' },
      )
    },
    90_000,
  )

  it('closes a second declined /compact whose refusal agy repaints at the same place', async () => {
    await withChat(
      { cwd: '/work/nothing-twice' },
      async ({ client }) => {
        client.send({ type: 'session:submitText', data: '/compact', submissionId: 'r-1' })
        expect((await client.next(receipt('r-1', (f) => f.state === 'cancelled'))).warning).toMatch(
          /nothing to compact/i,
        )
        // The old refusal is still on screen; agy draws the same one again.
        client.send({ type: 'session:submitText', data: '/compact', submissionId: 'r-2' })
        const second = await client.next(
          receipt('r-2', (f) => f.state === 'cancelled'),
          15_000,
        )
        expect(second.warning).toMatch(/nothing to compact/i)
        expect(second.rejected).toBe(true)
        // The queue goes on; after a turn there is something to compact again.
        client.send({ type: 'session:submitText', data: 'hello', submissionId: 'r-hello' })
        await client.next(receipt('r-hello', (f) => f.state === 'read'))
        client.send({ type: 'session:submitText', data: '/compact', submissionId: 'r-3' })
        await client.next(receipt('r-3', (f) => f.committed === true))
      },
      { FAKE_AGY_REFUSAL_IN_PLACE: '1' },
    )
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
      const unchanged = await client.next(receipt('a-rewind', (f) => f.committed === true))
      expect(unchanged.rejected).not.toBe(true)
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
  it('answers chat help locally and delivers the following question without opening a terminal panel', async () => {
    await withChat({ cwd: '/work/help' }, async ({ client, sessionId }) => {
      client.send({ type: 'session:submitText', data: 'first', submissionId: 'w-1' })
      await client.next(receipt('w-1', (f) => f.state === 'read'))
      client.send({ type: 'session:submitText', data: '/help', submissionId: 'w-help' })
      const help = await client.next(receipt('w-help', (f) => f.state === 'read'))
      expect(help.localResponseKind).toBe('session-help')
      expect(help.committed).toBe(true)
      expect(client.frames.some((f) => f.type === 'session:output' && String(f.data).includes('Shortcuts:'))).toBe(
        false,
      )
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: 'after help', submissionId: 'w-2' })
      await client.next(
        receipt('w-2', (f) => f.state === 'read'),
        20_000,
        at,
      )
      expect(await storedRequests(sessionId)).toEqual(['first', 'after help'])
    })
  }, 90_000)
})
