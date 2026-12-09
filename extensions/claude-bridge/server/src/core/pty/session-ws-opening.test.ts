import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'

// A `configPending` resume shows the chat before its CLI starts: history at
// once, the engine only after the client's hook upload, and a message sent
// meanwhile held as Queued and delivered after the start.
const h = vi.hoisted(() => ({
  wss: null as any,
  create: vi.fn(),
  submit: vi.fn(),
  preview: vi.fn(),
  sessions: new Map<string, any>(),
}))
vi.mock('ws', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ws')>()
  const { EventEmitter } = await import('node:events')
  return {
    ...actual,
    WebSocketServer: class extends EventEmitter {
      constructor() {
        super()
        h.wss = this
      }
    },
  }
})
vi.mock('../server/ws', () => ({ registerWsRoute: vi.fn() }))
vi.mock('./session-hibernation', () => ({
  hibernationBlocker: () => null,
  acquireWakeSlot: async () => () => {},
  promoteWake: vi.fn(),
  registerHibernationHandle: () => () => {},
}))
vi.mock('../auth/tokens', () => ({ resolveToken: async () => ({ userName: 'tester', tokenId: 'token' }) }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('../hooks/bridge-emitter', () => ({ emitBridgeEvent: vi.fn() }))
vi.mock('./session-history-preview', () => ({ previewHistory: h.preview }))
vi.mock('./session-manager', () => ({
  createSession: h.create,
  destroySession: vi.fn(),
  detachSession: vi.fn(),
  reattachSession: vi.fn(),
  findSessionByConversation: () => undefined,
  followCompactLinks: (id: string) => id,
  submitText: h.submit,
  writeInput: vi.fn(),
  getSession: (id: string) => h.sessions.get(id),
  countUserSessions: () => 0,
  getSessionTree: () => [],
  detachGraceMs: () => 600_000,
}))
vi.mock('./session-io', () => ({
  resendSessionTitle: vi.fn(),
  sendToClient: vi.fn(),
  trySendToClient: vi.fn(),
  socketWritable: () => true,
}))
import { WebSocket } from 'ws'
import { attachSessionWebSocket } from './session-ws'
import { sendToClient } from './session-io'
import { INPUT_BUDGET } from './session-input-budget'

class Socket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  send = vi.fn()
  ping = vi.fn()
  terminate = vi.fn()
  close() {
    this.readyState = WebSocket.CLOSED
    this.emit('close')
  }
  message(message: unknown) {
    return this.listeners('message')[0]!(JSON.stringify(message))
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))
const toClient = () => vi.mocked(sendToClient).mock.calls.map(([, m]) => m as any)
const frames = (socket: Socket) => socket.send.mock.calls.map(([f]) => JSON.parse(f))
// Each test its own conversation: an unfinished start keeps its resume lock.
let conversation = 0
const resume = (extra: Record<string, unknown> = {}) => ({
  type: 'session:resume',
  token: 'synthetic',
  conversationId: `conv-${++conversation}`,
  noSpawnOnNotFound: true,
  history: { mode: 'paged' },
  ...extra,
})

let socket: Socket
let started: { launched: boolean; config?: any; finish: (ok: boolean) => void }
beforeEach(() => {
  h.create.mockReset()
  h.submit.mockReset()
  h.preview.mockReset().mockReturnValue({ done: Promise.resolve(), continuation: () => undefined, stop: vi.fn() })
  h.sessions.clear()
  vi.mocked(sendToClient).mockClear()
  started = { launched: false, finish: () => {} }
  const session = { id: 's-new', ws: null as unknown, engine: 'antigravity', effort: 'high', model: 'm' }
  h.sessions.set(session.id, session)
  // Placement, then the engine start, which ends only when the test says so.
  h.create.mockImplementation(async (ws: unknown, _u: unknown, _t: unknown, config: any, _s: unknown, opening: any) => {
    session.ws = ws
    opening?.placed({
      sessionId: 's-new',
      engine: 'antigravity',
      transcript: '/transcripts/conv-1.jsonl',
      conversation: false,
      resumeNotFound: false,
    })
    await opening?.ready()
    started.launched = true
    started.config = config
    const ok = await new Promise<boolean>((resolve) => (started.finish = resolve))
    if (!ok) throw new Error('the CLI did not start')
    return session
  })
  attachSessionWebSocket({} as any)
  socket = new Socket()
  h.wss.emit('connection', socket)
})
afterEach(() => socket.close())

it('sends history before the CLI starts, starts it after config-ready, delivers a held message after', async () => {
  void socket.message(resume({ configPending: true }))
  await flush()
  // The start has not finished (it may never): the chat is shown already.
  // The early session:created tells the input budget too: the page checks a
  // message's size before the CLI has started.
  expect(toClient()[0]).toMatchObject({
    type: 'session:created',
    sessionId: 's-new',
    cliPending: true,
    inputBytes: INPUT_BUDGET.bytes,
  })
  expect(h.preview).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: 's-new', transcript: '/transcripts/conv-1.jsonl' }),
  )
  expect(started.launched).toBe(false)

  void socket.message({ type: 'session:submitText', data: 'hello', submissionId: 'm1' })
  await flush()
  expect(toClient().at(-1)).toMatchObject({ type: 'session:submission', id: 'm1', state: 'queued', text: 'hello' })
  expect(toClient().some((m) => m.rejected)).toBe(false)
  expect(h.submit).not.toHaveBeenCalled()

  void socket.message({ type: 'session:config-ready', hookSyncFailed: true, codexHookProtocol: 1 })
  await flush()
  expect(started.launched).toBe(true)
  expect(started.config).toMatchObject({ hookSyncFailed: true, codexHookProtocol: 1 })
  expect(h.submit).not.toHaveBeenCalled()

  started.finish(true)
  await flush()
  await flush()
  expect(frames(socket).map((f) => f.type)).toContain('session:started')
  expect(frames(socket).map((f) => f.type)).not.toContain('session:created')
  expect(h.submit).toHaveBeenCalledWith('s-new', 'hello', 'm1', undefined)
})

it('a config-ready that comes before the resume is handled is kept for it', async () => {
  void socket.message(resume({ configPending: true }))
  void socket.message({ type: 'session:config-ready' })
  await flush()
  expect(started.launched).toBe(true)
  expect(started.config.hookSyncFailed).toBe(false)
})

it('returns a held message with its text when the start fails', async () => {
  void socket.message(resume({ configPending: true }))
  await flush()
  void socket.message({ type: 'session:submitText', data: 'keep me', submissionId: 'm2' })
  void socket.message({ type: 'session:config-ready' })
  await flush()
  started.finish(false)
  await flush()
  await flush()
  expect(toClient().at(-1), JSON.stringify(toClient())).toMatchObject({
    id: 'm2',
    text: 'keep me',
    rejected: true,
    state: 'cancelled',
  })
  expect(h.submit).not.toHaveBeenCalled()
})

it('an older client without configPending resumes exactly as before', async () => {
  void socket.message(resume())
  await flush()
  expect(h.create.mock.calls[0]![5]).toBeUndefined()
  expect(h.preview).not.toHaveBeenCalled()
  expect(started.launched).toBe(true)
  started.finish(true)
  await flush()
  expect(frames(socket).map((f) => f.type)).toContain('session:created')
  expect(toClient().some((m) => m.cliPending)).toBe(false)
})
