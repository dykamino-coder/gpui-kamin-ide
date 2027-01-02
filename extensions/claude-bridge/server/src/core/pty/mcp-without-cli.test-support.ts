import { vi } from 'vitest'
import type { PtySession } from '../types/pty'

const mock = vi.hoisted(() => ({
  home: '',
  sessions: [] as PtySession[],
  /** What the client is sent, and the call of a tool on it. */
  send: vi.fn(),
  call: vi.fn(),
}))
export { mock }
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
vi.mock('./session-io', () => ({ sendToClient: mock.send, WS_SEND_MAX_BUFFER: 16 * 1024 * 1024 }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
