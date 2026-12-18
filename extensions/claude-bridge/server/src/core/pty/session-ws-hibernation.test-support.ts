import { afterEach, beforeEach, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import path from 'node:path'
const h = vi.hoisted(() => ({
  deleteData: vi.fn(),
  submit: vi.fn(),
  acquire: vi.fn(async (_ticket: unknown) => () => {}),
  promote: vi.fn(),
  hibernate: vi.fn(),
  handles: [] as any[],
  write: vi.fn(),
  rememberEffort: vi.fn(),
  wss: null as any,
  root: '',
  reattach: vi.fn((session: any, ws: any) => (session.ws = ws)),
  restartEffort: vi.fn(),
  restartModel: vi.fn(),
  create: vi.fn(),
  resolve: vi.fn(),
  detach: vi.fn(),
  destroy: vi.fn(),
  find: vi.fn(),
  sessions: new Map<string, any>(),
  events: new Map<string, (data: any) => void>(),
}))
export { h }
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
vi.mock('./effort-selection', () => ({
  effortForResume: () => null,
  forgetEffortSelection: vi.fn(),
  rememberEffortSelection: h.rememberEffort,
}))
vi.mock('../server/ws', () => ({ registerWsRoute: vi.fn() }))
vi.mock('./session-hibernation', () => ({
  hibernationBlocker: () => null,
  acquireWakeSlot: (_limit: unknown, ticket: unknown) => h.acquire(ticket),
  promoteWake: (ticket: { urgent: boolean }) => h.promote(ticket),
  registerHibernationHandle: (handle: any) => {
    h.handles.push(handle)
    return Object.assign(() => {}, { refresh: vi.fn() })
  },
}))
vi.mock('../auth/tokens', () => ({ resolveToken: h.resolve }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('../events/bus', () => ({
  eventBus: {
    emit: (name: string, data: any) => h.events.get(name)?.({ data }),
    on: (name: string, fn: (data: any) => void) => {
      h.events.set(name, fn)
      return Object.assign(() => {}, { refresh: vi.fn() })
    },
  },
}))
vi.mock('../hooks/bridge-emitter', () => ({ emitBridgeEvent: vi.fn() }))
vi.mock('./session-manager', () => ({
  createSession: h.create,
  destroySession: h.destroy,
  detachSession: h.detach,
  reattachSession: h.reattach,
  findSessionByConversation: h.find,
  followCompactLinks: (id: string) => id,
  writeInput: h.write,
  submitText: h.submit,
  resizeTerminal: vi.fn(),
  handleMcpResponse: vi.fn(),
  handleMcpDenied: vi.fn(),
  handleElicitationResponse: vi.fn(),
  getSession: (id: string) => h.sessions.get(id),
  countUserSessions: () => 0,
  restartWithEffort: h.restartEffort,
  restartWithModel: h.restartModel,
  restartWithSettings: (id: string, s: { model: string | null; effort: string | null }, ...rest: unknown[]) =>
    s.model !== h.sessions.get(id)?.model
      ? h.restartModel(id, s.model, ...rest)
      : h.restartEffort(id, s.effort, ...rest),
  getSessionTree: () => [],
  deleteSessionByConversationId: h.deleteData,
  detachGraceMs: () => 600_000,
  hibernateSession: h.hibernate,
}))
// Inert boundaries for the opt-in real PTY test. No user settings/provider.
vi.mock('./mcp-tasks', () => ({
  mcpIdentity: async () => ({ id: 'synthetic-endpoint', token: 'synthetic-endpoint-token' }),
  startMcpTaskDelivery: vi.fn(),
  settleMcpTask: vi.fn(async () => false),
  cancelEndedSessionTasks: vi.fn(async () => undefined),
  mcpTasks: { hasWorkingOwner: () => false },
}))
vi.mock('./session-settings', () => ({
  get SESSIONS_BASE() {
    return h.root
  },
  sanitizeDirName: () => 'fixture',
  writeSessionSettings: vi.fn(() => '{}'),
  writeSessionClaudeMd: vi.fn(),
  applySyncData: vi.fn(),
}))
vi.mock('./session-env', () => ({
  buildSessionEnv: () => ({ PATH: h.root, HOME: h.root }),
  modelForResume: (value: string) => value,
}))
vi.mock('./session-plugin-args', () => ({ buildSessionClaudeArgs: () => [] }))
vi.mock('./session-resume-helpers', () => ({
  findOrRecreateSettingsDir: () => h.root,
  xbasename: (value: string) => path.basename(value),
  repairTranscriptForResume: vi.fn(),
  resolveNewestInChain: () => null,
  lastModelEntryForResume: () => null,
  lastEffortEntryForResume: () => null,
}))
vi.mock('./jsonl-watcher', () => ({
  JsonlWatcher: class {
    start() {}
    stop() {}
    replayAll() {}
  },
}))
vi.mock('./session-io', () => ({
  resendSessionTitle: vi.fn(),
  sendToClient: vi.fn(),
  writeInputToSession: vi.fn(),
  submitTextToSession: vi.fn(),
  resizeSessionTerminal: vi.fn(),
  attachStartupAutoResponder: vi.fn(),
  attachOutputDebounce: vi.fn(),
  clearInputThrottle: vi.fn(),
}))
vi.mock('../proxy/native-mitm', () => ({ startNativeMitm: vi.fn() }))
vi.mock('../proxy/streaming-settings', () => ({ getStreamingSettings: async () => ({ enabled: false }) }))
vi.mock('./transcript-archive', () => ({ archiveTranscriptForSession: vi.fn(), dropArchivedTranscript: vi.fn() }))
import { WebSocket } from 'ws'
import { attachSessionWebSocket } from './session-ws'
import { sendToClient } from './session-io'

export class Socket extends EventEmitter {
  readonly OPEN = WebSocket.OPEN
  readyState: number = WebSocket.OPEN
  send = vi.fn()
  ping = vi.fn()
  terminate = vi.fn()
  close() {
    this.readyState = WebSocket.CLOSED
    this.emit('close')
  }
  message(message: any) {
    return this.listeners('message')[0]!(JSON.stringify(message))
  }
}

export const makeSession = (id: string, ws: Socket, extra: Record<string, unknown> = {}) => ({
  id,
  ws,
  tokenId: 'token',
  state: 'running',
  effort: 'max',
  model: 'opus-test',
  settingsDir: '/sessions/fixture',
  cwd: '/work',
  cliConversationId: 'conv-1',
  streamProtocol: 2,
  lastActivityAt: new Date(0),
  pty: { cols: 100, rows: 30, onExit: vi.fn(() => ({ dispose: vi.fn() })) },
  registeredTools: [{ name: 'user_tool', description: '', inputSchema: {} }],
  registeredResources: [],
  registeredResourceTemplates: [],
  registeredPrompts: [],
  launchConfig: { cwd: '/work', basePrompt: 'standing instructions', transcriptMirrorDir: '/mirror' },
  jsonlWatcher: { replayAll: vi.fn() },
  ...extra,
})

export const sent = (socket: Socket) => socket.send.mock.calls.map(([frame]) => JSON.parse(frame))

export let socket: Socket
beforeEach(() => {
  vi.useFakeTimers()
  h.create.mockReset()
  h.submit.mockReset()
  h.acquire.mockReset().mockImplementation(async () => () => {})
  h.promote.mockReset()
  h.find.mockReset()
  h.destroy.mockReset()
  h.hibernate.mockReset().mockResolvedValue(undefined)
  h.resolve.mockReset().mockResolvedValue({ userName: 'tester', tokenId: 'token' })
  h.sessions.clear()
  h.handles.length = 0
  vi.mocked(sendToClient).mockClear()
  attachSessionWebSocket({} as any)
  socket = new Socket()
  h.wss.emit('connection', socket)
})
afterEach(() => {
  socket.close()
  vi.clearAllTimers()
  vi.useRealTimers()
})

export async function asleepChat(extra: Record<string, unknown> = {}) {
  const session = makeSession('s-old', socket, extra)
  h.sessions.set(session.id, session)
  h.create.mockResolvedValueOnce(session)
  await socket.message({ type: 'session:create', token: 'synthetic' })
  const handle = h.handles.at(-1)
  expect(handle.awakeSessionId()).toBe('s-old')
  expect(handle.hibernate()).toBe(true)
  h.sessions.delete(session.id)
  return { session, handle }
}
