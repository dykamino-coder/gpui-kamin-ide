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

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as Frame
      this.frames.push(frame)
      if (frame.type === 'hook:execute') {
        this.hookCalls.push(frame)
        const deny = frame.command === 'user-deny'
        this.send({
          type: 'hook:response',
          requestId: frame.requestId,
          result: {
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
          },
        })
      }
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
  shutdownAll()
  await new Promise((r) => server.close(r))
  vi.unstubAllEnvs()
  try {
    fs.rmSync(state.home, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 })
  } catch (err) {
    if (process.platform !== 'win32') throw err
  }
}, 30_000)

describe('Antigravity chat over the Bridge session WebSocket', () => {
  const upload = async (token: string, kind: string, data: Record<string, unknown>) => {
    const hash = createHash('sha256').update(token).digest('hex').slice(0, 16)
    const response = await fetch(`http://127.0.0.1:${port}/api/sync/${hash}/${kind}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    expect(await response.json()).toEqual({ ok: true })
  }
  const chat = async (cwd: string, token = 'tok-a') => {
    const client = await Client.open(port)
    client.send({
      type: 'session:create',
      token,
      protocolVersion: 1,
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
      settings: JSON.stringify({
        hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'project-update' }] }] },
      }),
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
      expect(own.client.mcpCalls).toHaveLength(1)
      expect(JSON.stringify(own.client.mcpCalls[0])).toContain('rewritten.txt')
      await other.send('tool read deny')
      expect(other.client.hookCalls).toHaveLength(0)
      expect(other.client.mcpCalls).toHaveLength(1)
    } finally {
      own.close()
      other.close()
    }
  }, 90_000)

  it('creates a chat, switches it to plan before the first message and runs the task read-only', async () => {
    const { getSession } = await import('./session-core')
    const client = await Client.open(port)
    client.send({
      type: 'session:create',
      token: 'tok-a',
      protocolVersion: 1,
      cwd: '/work/project',
      engine: 'antigravity',
      model: 'fake-google-model',
    })
    const created = await client.next((f) => f.type === 'session:created' || f.type === 'session:error')
    expect(created).toMatchObject({ type: 'session:created', engine: 'antigravity' })
    const modes = await client.next((f) => f.type === 'session:claude-permissions' && f.available?.includes('plan'))
    expect(modes.available).toEqual(['default', 'plan'])

    // agy names the conversation at start but writes nothing until the first
    // turn: the mode change restarts the chat afresh, not on a missing conversation.
    await client.next((f) => f.type === 'session:conversation-id')
    // The user picks once the chat is idle: Bridge's own /mcp check at agy's
    // first prompt has ended.
    const { engineModeChangeBlocker } = await import('./permission-modes')
    await expect
      .poll(() => engineModeChangeBlocker(getSession(created.sessionId)!, 'plan'), { timeout: 20_000 })
      .toBeUndefined()
    const from = client.frames.length
    client.send({ type: 'session:change-claude-permission-mode', sessionId: created.sessionId, mode: 'plan' })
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
      await client.next((f) => f.type === 'session:submission' && f.id === submissionId, 20_000, at)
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
    client.send({ type: 'session:end' })
    client.close()
  }, 90_000)
})
