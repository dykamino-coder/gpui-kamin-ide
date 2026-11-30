import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineLaunch } from './engine-driver'
import type { PtySession } from './types'
import { AntigravityTranscript } from './antigravity-transcript'
import { lineEngine, isUsagelessItemLine } from '../../shared/engine-accounting'

const h = vi.hoisted(() => ({ root: '', port: 0, watches: [] as string[] }))
vi.mock('node:os', async (original) => {
  const real = await original<typeof import('node:os')>()
  return { ...real, default: { ...real, homedir: () => h.root }, homedir: () => h.root }
})
vi.mock('../config', () => ({
  config: {
    get port() {
      return h.port
    },
  },
}))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn() }))
vi.mock('../logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))
vi.mock('./mcp-tasks', () => ({ mcpIdentity: async () => ({ id: 'fake-endpoint', token: 'fake-local-secret' }) }))
vi.mock('./session-env', () => ({ buildInteractiveEnv: () => ({ ...process.env }) }))
// Изолируем индексирование DuckDB; реальные проекция, PTY, relay и MCP gateway.
vi.mock('./session-jsonl-wiring', () => ({
  attachSessionJsonlWatcher: (_s: unknown, _c: unknown, _t: unknown, hooks: { fixedTranscript: string }) =>
    h.watches.push(hooks.fixedTranscript),
}))

let root = ''
const sessions: PtySession[] = []
const servers: http.Server[] = []
let gatewaySession: PtySession
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-'))
  h.root = root
  h.watches.length = 0
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', root)
})
afterEach(async () => {
  for (const session of sessions.splice(0)) {
    session.outputDebounce?.dispose()
    if (session.state !== 'exited') {
      const exit = new Promise<void>((resolve) => session.pty.onExit(() => resolve()))
      session.pty.kill()
      await exit
    }
  }
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const rows = (file: string) =>
  fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

describe('Antigravity incremental transcript projection (unverified native schema)', () => {
  it('keeps split UTF-8, skips unknown records and resumes from the committed byte offset', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const diagnostic = vi.fn()
    const mapper = new AntigravityTranscript(input, output, 'native', diagnostic)
    const line = Buffer.from(JSON.stringify({ type: 'assistant', content: 'Привет', unknown: { safe: true } }) + '\n')
    fs.writeFileSync(input, line.subarray(0, line.length - 4))
    mapper.drain()
    expect(rows(output)).toEqual([])
    fs.appendFileSync(input, line.subarray(line.length - 4))
    fs.appendFileSync(input, '{"new_google_event":true}\ninvalid\n')
    mapper.drain()
    expect(rows(output)[0].message.content).toEqual([{ type: 'text', text: 'Привет' }])
    expect(diagnostic).toHaveBeenCalledTimes(2)
    const resumed = new AntigravityTranscript(input, output, 'native', diagnostic)
    resumed.drain()
    expect(resumed.bytesRead).toBe(0)
    fs.appendFileSync(input, '{"type":"user","content":"next"}\n')
    resumed.drain()
    expect(rows(output)).toHaveLength(2)
    expect(rows(output)[1].parentUuid).toBe(rows(output)[0].uuid)
    expect(lineEngine(rows(output)[0])).toBe('antigravity')
    expect(isUsagelessItemLine(rows(output)[0])).toBe(true)
  })

  it('measures throughput and memory on 30,000 records without retaining the log', () => {
    const input = path.join(root, 'native.jsonl'),
      output = path.join(root, 'projection.jsonl')
    const count = 30000
    const line = JSON.stringify({ type: 'assistant', content: 'bounded synthetic message' }) + '\n'
    fs.writeFileSync(input, line.repeat(count))
    const mapper = new AntigravityTranscript(input, output, 'benchmark', () => {})
    const before = process.memoryUsage().heapUsed
    const start = performance.now()
    mapper.drain()
    const elapsed = performance.now() - start
    const memory = Math.max(0, process.memoryUsage().heapUsed - before)
    console.info(`Antigravity mapper: ${Math.round(count / (elapsed / 1000))} records/s; heap delta ${memory} bytes`)
    expect(mapper.bytesRead).toBe(fs.statSync(input).size)
    expect(memory).toBeLessThan(64 * 1024 * 1024)
    expect(elapsed).toBeLessThan(30000)
    expect(rows(output)).toHaveLength(count)
    mapper.drain()
    expect(mapper.bytesRead).toBe(fs.statSync(input).size)
  }, 40000)

  it('bounds oversized and torn records and recovers the last checkpoint after a crash', () => {
    const input = path.join(root, 'native.jsonl'),
      output = path.join(root, 'projection.jsonl')
    const diagnostic = vi.fn()
    fs.writeFileSync(input, 'x'.repeat(1100000) + '\n{"type":"user","content":"ok"}\n')
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(diagnostic).toHaveBeenCalledWith('oversized record')
    const original = fs.readFileSync(output, 'utf8')
    fs.appendFileSync(output, '{crash')
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(fs.readFileSync(output, 'utf8')).toBe(original)
  })
})

async function start(resume?: PtySession, deferred = false) {
  const { antigravityDriver } = await import('./antigravity-launch')
  const gateway = await import('./session-mcp-call')
  const messages: Record<string, any>[] = []
  let session!: PtySession
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: (raw: string) => {
      const message = JSON.parse(raw)
      messages.push(message)
      if (message.type === 'mcp:call')
        queueMicrotask(() => {
          if (message.input.path === 'denied.txt') gateway.handleMcpDenied(message.requestId, 'Denied on client')
          else
            gateway.handleMcpResponse(message.requestId, { content: [{ type: 'text', text: 'Client file content' }] })
        })
    },
  }
  if (!resume) {
    const server = http.createServer(async (req, res) => {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw)
      expect(req.headers.authorization).toBe('Bearer fake-local-secret')
      let result
      try {
        if (body.method === 'initialize')
          result = {
            protocolVersion: body.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'fake-bridge', version: '0' },
          }
        else if (body.method === 'tools/list') result = { tools: gatewaySession.registeredTools }
        else result = await gateway.sendMcpCall(gatewaySession, body.params.name, body.params.arguments)
      } catch (error) {
        result = { isError: true, content: [{ type: 'text', text: (error as Error).message }] }
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    servers.push(server)
    h.port = (server.address() as { port: number }).port
  }
  let output = ''
  const launch: EngineLaunch = {
    ws: ws as never,
    userName: 'fixture',
    tokenId: 'fixture',
    sessionId: `fake-${sessions.length}`,
    settingsDir: resume?.settingsDir ?? path.join(root, 'session'),
    settingsDirSource: resume ? 'reuse' : 'fresh',
    config: {
      engine: 'antigravity',
      model: 'fake-google-model',
      resumeConversationId: resume?.cliConversationId ?? undefined,
      deferTranscript: deferred,
      carryRegistrations: {
        registeredTools: [{ name: 'Read', description: 'Client read', inputSchema: { type: 'object' } }],
        registeredResources: [],
        registeredResourceTemplates: [],
        registeredPrompts: [],
      },
    },
    requestedResumeId: resume?.cliConversationId ?? undefined,
    resumeNotFound: false,
    manifest: null,
    host: {
      register: (s) => {
        session = s
        gatewaySession = s
        s.engine = 'antigravity'
      },
      finalizeExit: () => {},
      recordCompactLink: () => {},
      followCompactLinks: (id) => id,
      cleanupSessionDir: () => {},
    },
  }
  session = await antigravityDriver.launch(launch)
  sessions.push(session)
  session.pty.onData((data) => {
    output += data
  })
  await expect.poll(() => output, { timeout: 15000 }).toContain('agy>')
  return { session, messages, output: () => output, projection: () => h.watches.at(-1)! }
}

describe('Antigravity interactive driver through a real PTY and fake CLI', () => {
  it('runs text and client tools, denies native tools, finishes only on Stop and resumes without duplicates', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && rows(cli.projection()).length, { timeout: 15000 })
      .toBe(2)
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork()).toBeNull()
    const app = path.join(cli.session.settingsDir, '.bridge-antigravity-home', '.gemini', 'antigravity-cli')
    cli.session.pty.write('wait for Stop\r')
    await expect.poll(() => fs.existsSync(path.join(app, 'fake-stop.pending')), { timeout: 15000 }).toBe(true)
    expect(sessionCliControl(cli.session)?.liveWork()).not.toBeNull()
    fs.writeFileSync(path.join(app, 'fake-stop.release'), '')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork()).toBeNull()
    for (const command of ['tool allow', 'tool deny', 'native']) {
      cli.session.pty.write(command + '\r')
      await expect
        .poll(() => rows(cli.projection()).at(-1)?.message.content?.[0]?.text, { timeout: 15000 })
        .toBe(`Fake response: ${command}`)
      await expect.poll(() => sessionCliControl(cli.session)?.liveWork()).toBeNull()
    }
    expect(cli.messages.filter((m) => m.type === 'mcp:call')).toHaveLength(2)
    const saved = rows(cli.projection())
    expect(JSON.stringify(saved)).toContain('Client file content')
    expect(JSON.stringify(saved)).toContain('Denied on client')
    expect(JSON.stringify(saved)).toContain('Native tool denied')
    const exit = new Promise<void>((resolve) => cli.session.pty.onExit(() => resolve()))
    cli.session.pty.write('/exit\r')
    await exit
    const resumed = await start(cli.session)
    expect(rows(resumed.projection())).toEqual(saved)
    resumed.session.pty.write('after resume\r')
    await expect.poll(() => rows(resumed.projection()).length, { timeout: 15000 }).toBe(saved.length + 2)
    expect(rows(resumed.projection()).slice(0, saved.length)).toEqual(saved)
    resumed.session.pty.write('tool deny\r')
    await expect.poll(() => resumed.messages.filter((m) => m.type === 'mcp:call').length, { timeout: 15000 }).toBe(1)
    await expect.poll(() => sessionCliControl(resumed.session)?.liveWork()).toBeNull()
    expect(JSON.stringify(rows(resumed.projection()).slice(saved.length + 2))).toContain('Denied on client')
  }, 60000)

  it('reports remote sign-in and closes the hook relay and child process on stop', async () => {
    const cli = await start(undefined, true)
    expect(h.watches).toHaveLength(0)
    cli.session.attachTranscript?.()
    expect(h.watches).toHaveLength(1)
    cli.session.pty.write('/auth\r')
    await expect
      .poll(() => cli.messages.find((m) => m.type === 'session:engine-auth' && m.url), { timeout: 15000 })
      .toMatchObject({ engine: 'antigravity', required: true, url: 'https://accounts.google.com/fake-bridge-login' })
    cli.session.pty.write('/child\r')
    const pidFile = path.join(
      cli.session.settingsDir,
      '.bridge-antigravity-home',
      '.gemini',
      'antigravity-cli',
      'fake-child.pid',
    )
    await expect.poll(() => fs.existsSync(pidFile)).toBe(true)
    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    const relay = fs.readFileSync(path.join(path.dirname(pidFile), 'fake-relay-address'), 'utf8')
    expect((await fetch(relay)).status).toBe(403)
    const exit = new Promise<void>((resolve) => cli.session.pty.onExit(() => resolve()))
    cli.session.pty.kill()
    await exit
    await expect(fetch(relay)).rejects.toThrow()
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0)
            return true
          } catch {
            return false
          }
        },
        { timeout: 10000 },
      )
      .toBe(false)
  }, 40000)
})
