// 1.0.188 live round, #1924: an ordinary client-run call (the Bash or Grep a
// live child runs — not a durable task, so the client never journals it) must
// not stay RUNNING when its KaminIDE app is killed. Real HTTP handler, real
// pending-call bookkeeping, real command reports from the client library;
// each "app" is a socket plus its own client process instance.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'
import { MODERN_MCP } from './mcp-modern'

const mock = vi.hoisted(() => ({
  home: '',
  sessions: [] as PtySession[],
  call: vi.fn(),
}))
vi.mock('node:os', async (original) => ({
  default: { ...(await original<typeof import('node:os')>()), homedir: () => mock.home },
}))
vi.mock('./session-manager', () => ({
  getSession: (id: string) => mock.sessions.find((s) => s.id === id),
  sendMcpCall: mock.call,
}))
// This fixture owns synthetic sessions without a CLI. Keep the real MCP HTTP
// handler, delivery and cancellation, but don't start the three engine runtimes.
vi.mock('./session-core', () => ({
  get sessions() {
    return new Map(mock.sessions.map((s) => [s.id, s]))
  },
}))
vi.mock('./engine-drivers', () => ({ engineDriver: () => ({ id: 'claude' }) }))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({
  sendToClient: (ws: App['ws'], frame: Frame) => ws.readyState === 1 && (ws.frames.push(frame), true),
  WS_SEND_MAX_BUFFER: 16 * 1024 * 1024,
}))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))

type Frame = { type: string; requestId?: string; toolName?: string }
type Snapshot = (
  pending: ReadonlyMap<string, unknown>,
  owner: string | undefined,
  shells: [],
  asked: ReadonlyMap<string, unknown>,
) => { calls: Array<{ id: string; output: string }>; shells: []; instance?: string }
interface App {
  ws: { readyState: number; bufferedAmount: number; frames: Frame[] }
  /** The calls this client process received and still runs. */
  running: Map<string, { output?: undefined }>
  snapshot: Snapshot
}

let calls: typeof import('./session-mcp-call')
let commands: typeof import('./commands')
let replay: typeof import('./session-reattach-replay')
let lost: typeof import('./mcp-task-lost')
let app: Hono
let session: PtySession
let nextId = 1

const CLIENT_EVENTS = new URL('../../../../packages/client/host/tab-command-events.ts', import.meta.url).href

/** A KaminIDE app process: a fresh module graph gives it its own client instance. */
async function launchApp(): Promise<App> {
  vi.resetModules()
  const { commandSnapshot } = (await import(/* @vite-ignore */ CLIENT_EVENTS)) as { commandSnapshot: Snapshot }
  return { ws: { readyState: 1, bufferedAmount: 0, frames: [] }, running: new Map(), snapshot: commandSnapshot }
}
/** The app's socket is (re)bound to the session and it reports its commands. */
async function attach(client: App, asked = new Map<string, unknown>()): Promise<void> {
  session.ws = client.ws as unknown as PtySession['ws']
  await commands.acceptCommandReport(session, client.snapshot(client.running, undefined, [], asked))
}
/** The app takes the call frames sent to it on its current socket. */
function receive(client: App): string[] {
  const ids = client.ws.frames.filter((f) => f.type === 'mcp:call').map((f) => f.requestId!)
  for (const id of ids) client.running.set(id, {})
  return ids
}
function kill(client: App): void {
  client.ws.readyState = 3
  client.running.clear()
}
function answer(client: App, requestId: string, text: string): void {
  client.running.delete(requestId)
  calls.settleMcpResult(session.id, { type: 'mcp:response', requestId, result: { content: [{ type: 'text', text }] } })
}

function toolCall(mode: 'legacy' | 'modern', name: string, args: Record<string, unknown>) {
  const meta = {
    'io.modelcontextprotocol/protocolVersion': MODERN_MCP,
    'io.modelcontextprotocol/clientCapabilities': {},
  }
  const params = { name, arguments: args }
  return Promise.resolve(
    app.request('/mcp/' + session.mcpEndpoint!.id, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + session.mcpEndpoint!.token,
        'Content-Type': 'application/json',
        ...(mode === 'legacy'
          ? {}
          : { 'MCP-Protocol-Version': MODERN_MCP, 'Mcp-Method': 'tools/call', 'Mcp-Name': name }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: nextId++,
        method: 'tools/call',
        params: mode === 'legacy' ? params : { ...params, _meta: meta },
      }),
    }),
  ).then(async (response) => {
    const raw = await response.text()
    const data = raw
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)))
    if (!data.length) throw new Error('not a stream: ' + raw.slice(0, 400))
    return data[data.length - 1].result as { isError?: boolean; content: Array<{ text: string }> }
  })
}

beforeAll(async () => {
  mock.home = await fs.mkdtemp(path.join(os.tmpdir(), 'kamin-mcp-lost-client-'))
  const tasks = await import('./mcp-tasks')
  calls = await import('./session-mcp-call')
  commands = await import('./commands')
  replay = await import('./session-reattach-replay')
  lost = await import('./mcp-task-lost')
  const { handleMcpRequest } = await import('./mcp-http-handler')
  app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
  session = {
    id: 'lost-client-pty',
    mcpEndpoint: await tasks.mcpIdentity('synthetic-user', '/synthetic/lost-client'),
    mcpToken: 'synthetic',
    mcpLog: [],
    registeredTools: [],
    pendingElicitations: new Map(),
    ws: { readyState: 1 },
    mcpCallCount: 0,
    inputCount: 0,
    mcpInitialized: true,
    mcpLastError: null,
    lastActivityAt: new Date(),
  } as unknown as PtySession
  mock.sessions = [session]
  mock.call.mockImplementation(
    (_id: string, tool: string, input: Record<string, unknown>, signal?: AbortSignal, requestId?: string) =>
      calls.sendMcpCall(session, tool, input, signal, requestId),
  )
  tasks.startMcpTaskDelivery(() => mock.sessions)
})
afterEach(() => {
  expect(calls.pendingMcpCalls.size).toBe(0)
})
afterAll(async () => {
  mock.sessions = []
  calls?.rejectAllPending('test cleanup')
  if (!path.resolve(mock.home).startsWith(path.resolve(os.tmpdir()) + path.sep + 'kamin-mcp-lost-client-'))
    throw new Error('Unexpected test home')
  await fs.rm(mock.home, { recursive: true, force: true })
})

describe('an ordinary client-run call whose app was killed', () => {
  it.each(['legacy', 'modern'] as const)(
    '%s: the relaunched app gets the read-only call once; the Bash is answered as lost, never run again',
    async (mode) => {
      const first = await launchApp()
      await attach(first)
      const bash = toolCall(mode, 'Bash', { command: 'echo kA >> marker.txt; sleep 150' })
      const grep = toolCall(mode, 'Grep', { pattern: 'marker', path: '.' })
      await vi.waitFor(() => expect(first.ws.frames.filter((f) => f.type === 'mcp:call')).toHaveLength(2))
      const [bashId, grepId] = receive(first)
      // The running app reports what it runs, as it does on every change.
      await commands.acceptCommandReport(session, first.snapshot(first.running, undefined, [], new Map()))

      kill(first)
      const second = await launchApp()
      // The reattached app answers the server's commands:request: the relaunched one runs nothing.
      await attach(second)

      expect((await bash).content[0]!.text).toBe(lost.LOST_RUN_REASON)
      expect((await bash).isError).toBe(true)
      expect(receive(second)).toEqual([grepId])
      expect(second.ws.frames.some((f) => f.requestId === bashId && f.type === 'mcp:call')).toBe(false)
      answer(second, grepId!, 'marker.txt:1:kA')
      expect((await grep).content[0]!.text).toBe('marker.txt:1:kA')
    },
  )

  it('a write whose permission card was open is asked again by each relaunched app, and runs once', async () => {
    let app = await launchApp()
    await attach(app)
    const write = toolCall('modern', 'Write', { file_path: 'a.txt', content: 'x' })
    await vi.waitFor(() => expect(app.ws.frames.some((f) => f.type === 'mcp:call')).toBe(true))
    const [id] = receive(app)
    for (let restart = 0; restart < 2; restart++) {
      await attach(app, new Map([[id!, true]]))
      kill(app)
      app = await launchApp()
      await attach(app)
      expect(receive(app)).toEqual([id])
    }
    // Allowed: from here on it may have changed the file, so it is never run again.
    await attach(app, new Map([[id!, true]]))
    await attach(app)
    kill(app)
    app = await launchApp()
    await attach(app)
    expect(receive(app)).toEqual([])
    expect((await write).content[0]!.text).toBe(lost.LOST_RUN_REASON)
  })

  it('a read-only call lost twice is answered with the reason the second time', async () => {
    const first = await launchApp()
    await attach(first)
    const grep = toolCall('legacy', 'Grep', { pattern: 'x', path: '.' })
    await vi.waitFor(() => expect(first.ws.frames.some((f) => f.type === 'mcp:call')).toBe(true))
    receive(first)
    await attach(first)
    kill(first)
    const second = await launchApp()
    await attach(second)
    expect(receive(second)).toHaveLength(1)
    kill(second)
    const third = await launchApp()
    await attach(third)
    expect(receive(third)).toEqual([])
    expect((await grep).content[0]!.text).toBe(lost.LOST_RUN_REASON)
  })

  it('the same app on a new socket (network cut) keeps its running Bash and answers it there', async () => {
    const client = await launchApp()
    await attach(client)
    const bash = toolCall('legacy', 'Bash', { command: 'sleep 30' })
    await vi.waitFor(() => expect(client.ws.frames.some((f) => f.type === 'mcp:call')).toBe(true))
    const [id] = receive(client)
    await attach(client)
    client.ws = { readyState: 1, bufferedAmount: 0, frames: [] }
    await attach(client)
    expect(receive(client)).toEqual([])
    answer(client, id!, 'slept')
    expect((await bash).content[0]!.text).toBe('slept')
  })

  it('no app comes back within the window: the call is answered with the reason before the session ends', async () => {
    const client = await launchApp()
    await attach(client)
    const bash = toolCall('modern', 'Bash', { command: 'sleep 150' })
    await vi.waitFor(() => expect(client.ws.frames.some((f) => f.type === 'mcp:call')).toBe(true))
    receive(client)
    kill(client)
    let answered = false
    void bash.then(() => (answered = true))
    const ended = new Promise<boolean>((resolve) =>
      replay.endAbandonedSession(session, 600_000, () => resolve(answered)),
    )
    // The session ends only after the CLI was handed the answer.
    expect(await ended).toBe(true)
    const result = await bash
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toContain('did not come back within 10 minutes')
    expect(result.content[0]!.text).toContain('its result is lost')
  })

  it('says that the call was not run when its card was still open', async () => {
    const client = await launchApp()
    await attach(client)
    const write = toolCall('modern', 'Write', { file_path: 'a.txt', content: 'x' })
    await vi.waitFor(() => expect(client.ws.frames.some((f) => f.type === 'mcp:call')).toBe(true))
    await attach(client, new Map([[receive(client)[0]!, true]]))
    kill(client)
    await new Promise<void>((end) => replay.endAbandonedSession(session, 600_000, end))
    expect((await write).content[0]!.text).toContain('permission and had not been started')
  })
})
