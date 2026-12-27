// A shell command of Claude is a durable task: it goes to the background when
// it is long. Its permission card may stay open for an hour, or be lost with
// the app. Real HTTP handler, task store and delivery; the app is the client
// library's real executor and journal, its person a list of open cards.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'
import { MODERN_MCP, TASK_EXTENSION } from './mcp-modern'
import { TASK_LIMITS } from './mcp-task-record'
import type { JournalStore } from '../../../../packages/client/host/mcp-receipts'
import { McpExecutorJournal } from '../../../../packages/client/host/mcp-journal'
import { McpTaskExecutor } from '../../../../packages/client/host/mcp-task-executor'

const mock = vi.hoisted(() => ({ home: '', sessions: [] as PtySession[] }))
vi.mock('node:os', async (original) => ({
  default: { ...(await original<typeof import('node:os')>()), homedir: () => mock.home },
}))
vi.mock('./session-manager', () => ({
  getSession: (id: string) => mock.sessions.find((s) => s.id === id),
  sendMcpCall: vi.fn(),
}))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({
  sendToClient: (ws: { readyState: number; take?: (frame: Frame) => void }, frame: Frame) =>
    ws.readyState === 1 && (ws.take?.(frame), true),
}))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))

interface Frame {
  type: string
  requestId: string
  taskOwner: string
  executorId?: string
  taskDeadlineMs?: number
  cancelRequested?: boolean
}
const MINUTE = 60_000
const grace = TASK_LIMITS.foregroundGraceMs
let tasks: typeof import('./mcp-tasks')
let report: typeof import('./mcp-call-report')
let settleLostTask: typeof import('./mcp-task-lost').settleLostTask
let http: Hono
let session: PtySession
let files: Map<string, string>
let ran: string[]

/** One KaminIDE process: `cards` are its open permission cards. */
function launchApp(pid: number, dead: number[] = []) {
  const store: JournalStore = {
    open: async () => {},
    list: async () => [...files.keys()],
    read: async (name) => files.get(name),
    size: async (name) => files.get(name)?.length,
    write: async (name, json, exclusive) => !(exclusive && files.has(name)) && !!files.set(name, json),
    remove: async (name) => void files.delete(name),
    hash: (text) => createHash('sha256').update(text).digest('hex'),
    runner: () => pid,
    runnerGone: (runner) => dead.includes(runner),
    uuid: () => randomUUID(),
  }
  const executor = new McpTaskExecutor(new McpExecutorJournal(store))
  const cards = new Map<string, () => void>()
  const running = new Map<string, Frame>()
  const cancelled: string[] = []
  const owner = session.mcpEndpoint!.id
  const say = () => report.holdForPerson(session, new Set(cards.keys()), new Set(running.keys()))
  const transport = {
    owner,
    sessionId: session.id,
    current: () => session.ws === (ws as unknown),
    deliver: async () => {},
    send: (frame: { type: string; state?: string }) => {
      if (frame.type !== 'mcp:receipt') return
      const receipt = frame as unknown as Parameters<typeof tasks.receiveMcpReceipt>[1]
      void (receipt.state === 'lost' ? settleLostTask(session, receipt) : tasks.receiveMcpReceipt(session, receipt))
    },
  }
  const ws = {
    readyState: 1,
    take: (frame: Frame) => {
      if (frame.type === 'mcp:cancel' || frame.cancelRequested) cancelled.push(frame.requestId)
      if (frame.type === 'mcp:task-status') void executor.status(frame, transport as never)
      if (frame.type !== 'mcp:call') return
      const execute = async () => {
        running.set(frame.requestId, frame)
        cards.set(frame.requestId, () => {
          cards.delete(frame.requestId)
          say()
          ran.push(frame.requestId)
        })
        say()
      }
      void executor.offer(frame, { ...transport, execute } as never)
    },
  }
  return {
    cards,
    running,
    cancelled,
    connect: async () => {
      session.ws = ws as unknown as PtySession['ws']
      say()
      tasks.registerMcpExecutor(session, await executor.id())
    },
    close: () => {
      ws.readyState = 3
      report.holdForPerson(session)
    },
    finish: async (requestId: string, text: string) => {
      const result = { exitCode: 0, content: [{ type: 'text', text }] }
      const executorId = await executor.id()
      expect(
        await tasks.settleMcpTask(session, { type: 'mcp:response', requestId, taskOwner: owner, executorId, result }),
      ).toBe(true)
      running.delete(requestId)
      say()
    },
  }
}

/** Claude's shell call: the last message of its stream. */
async function bash(command: string) {
  const capabilities = { extensions: { [TASK_EXTENSION]: {} } }
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': MODERN_MCP,
    'io.modelcontextprotocol/clientCapabilities': capabilities,
  }
  const response = await http.request('/mcp/' + session.mcpEndpoint!.id, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + session.mcpEndpoint!.token,
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': MODERN_MCP,
      'Mcp-Method': 'tools/call',
      'Mcp-Name': 'Bash',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'Bash', arguments: { command }, _meta },
    }),
  })
  const data = (await response.text()).split('\n').filter((line) => line.startsWith('data: '))
  return JSON.parse(data.at(-1)!.slice(6)).result as Record<string, unknown> & { content?: { text: string }[] }
}
/** Time passes and every deadline that is due is acted on. */
async function pass(ms: number) {
  vi.setSystemTime(Date.now() + ms)
  await tasks.drainMcpTasks()
}
const only = async (cards: ReadonlyMap<string, unknown>) => {
  await vi.waitFor(() => expect(cards.size).toBe(1))
  return [...cards.keys()][0]!
}
const record = async (id: string) => (await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))!

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  mock.home = await fs.mkdtemp(path.join(os.tmpdir(), 'kamin-mcp-person-'))
  tasks = await import('./mcp-tasks')
  report = await import('./mcp-call-report')
  ;({ settleLostTask } = await import('./mcp-task-lost'))
  const { handleMcpRequest } = await import('./mcp-http-handler')
  http = new Hono().post('/mcp/:sessionId', handleMcpRequest)
  session = {
    id: 'person',
    mcpEndpoint: await tasks.mcpIdentity('synthetic-user', '/synthetic/person'),
    mcpToken: 'synthetic',
    mcpLog: [],
    registeredTools: [],
    lastActivityAt: new Date(),
  } as unknown as PtySession
  mock.sessions = [session]
  tasks.startMcpTaskDelivery(() => mock.sessions)
}, 60_000)
beforeEach(() => {
  files = new Map()
  ran = []
})
afterEach(async () => {
  TASK_LIMITS.foregroundGraceMs = grace
  for (const task of await tasks.mcpTasks.working())
    await tasks.mcpTasks.update(task.owner, task.taskId, (t) => void (t.status = 'cancelled'))
})
afterAll(async () => {
  mock.sessions = []
  vi.useRealTimers()
  await fs.rm(mock.home, { recursive: true, force: true })
})

it('a command allowed after an hour runs and answers its own call: neither it nor the CLI went on without it', async () => {
  TASK_LIMITS.foregroundGraceMs = 3_000 // Longer than a card takes to be recorded on a loaded machine.
  const app = launchApp(1)
  await app.connect()
  const answer = bash('echo late')
  const id = await only(app.cards)
  await vi.waitFor(async () => expect((await record(id)).person?.since).toBeDefined())
  await pass(60 * MINUTE)
  // The foreground wait is over by the real clock, not by the command's.
  await new Promise((resolve) => setTimeout(resolve, 3_100))
  expect(app.cancelled).toEqual([])
  app.cards.get(id)!()
  await app.finish(id, 'late')
  expect(await answer).toMatchObject({ exitCode: 0, content: [{ text: 'late' }] })
  expect(ran).toEqual([id])
})

it('a command already in the background keeps its whole deadline for the run after Allow', async () => {
  TASK_LIMITS.foregroundGraceMs = 0
  const app = launchApp(1)
  await app.connect()
  expect(await bash('make')).toMatchObject({ resultType: 'task', status: 'working' })
  const id = await only(app.cards)
  await vi.waitFor(async () => expect((await record(id)).person?.since).toBeDefined())
  for (let hour = 0; hour < 3; hour++) await pass(60 * MINUTE)
  expect((await record(id)).cancelRequested).toBeUndefined()
  app.cards.get(id)!()
  await vi.waitFor(async () => expect((await record(id)).person?.since).toBeUndefined())
  await pass(TASK_LIMITS.executionMs - MINUTE)
  expect(app.cancelled).toEqual([])
  await pass(2 * MINUTE)
  await vi.waitFor(() => expect(app.cancelled).toContain(id))
  expect(await record(id)).toMatchObject({ cancelReason: 'deadline' })
})

it('a card lost with its app is asked again by the relaunched one, and the command runs once', async () => {
  TASK_LIMITS.foregroundGraceMs = 0
  const first = launchApp(1)
  await first.connect()
  await bash('echo once')
  const id = await only(first.cards)
  await vi.waitFor(async () => expect((await record(id)).person?.asked).toBe(true))
  first.close()
  await pass(3 * MINUTE)
  const second = launchApp(2, [1])
  await second.connect()
  expect(await only(second.cards)).toBe(id)
  expect(ran).toEqual([])
  // Its own deadline counts the time nobody could answer, and nothing else.
  expect(second.running.get(id)!.taskDeadlineMs).toBeGreaterThan(Date.now() + TASK_LIMITS.executionMs - 4 * MINUTE)
  second.cards.get(id)!()
  await second.finish(id, 'once')
  expect(ran).toEqual([id])
  expect(await record(id)).toMatchObject({ status: 'completed', result: { exitCode: 0 } })
})

it('a command that had started when its app closed is not offered again', async () => {
  TASK_LIMITS.foregroundGraceMs = 0
  const first = launchApp(1)
  await first.connect()
  await bash('deploy')
  const id = await only(first.cards)
  await vi.waitFor(async () => expect((await record(id)).person?.asked).toBe(true))
  first.cards.get(id)!()
  await vi.waitFor(async () => expect((await record(id)).person?.asked).toBe(false))
  first.close()
  const second = launchApp(2, [1])
  await second.connect()
  await vi.waitFor(async () => expect((await record(id)).status).not.toBe('working'))
  expect(JSON.stringify((await record(id)).result)).toContain('its result is lost')
  expect(second.cards.size).toBe(0)
  expect(ran).toEqual([id])
})

it('says that the command was not run when the app never comes back to its card', async () => {
  TASK_LIMITS.foregroundGraceMs = 0
  const app = launchApp(1)
  await app.connect()
  await bash('never')
  const id = await only(app.cards)
  await vi.waitFor(async () => expect((await record(id)).person?.asked).toBe(true))
  app.close()
  await tasks.settleAbandonedTasks(session, 10 * MINUTE)
  const text = JSON.stringify((await record(id)).result)
  expect(text).toContain('did not come back within 10 minutes')
  expect(text).toContain('permission and had not been started')
})

it('a restarted server runs the clock again only from its start until the app reports the card', async () => {
  TASK_LIMITS.foregroundGraceMs = 0
  const app = launchApp(1)
  await app.connect()
  await bash('wait')
  const id = await only(app.cards)
  await vi.waitFor(async () => expect((await record(id)).person?.since).toBeDefined())
  // The process ended without a disconnect: only the record knows of the card.
  session.ws = { readyState: 3 } as PtySession['ws']
  await pass(60 * MINUTE)
  expect(await record(id)).toMatchObject({ status: 'working', person: { asked: true } })
  expect((await record(id)).cancelRequested).toBeUndefined()
  expect((await record(id)).person?.since).toBeUndefined()
  await pass(TASK_LIMITS.executionMs)
  expect((await record(id)).cancelRequested).toBe(true)
})
