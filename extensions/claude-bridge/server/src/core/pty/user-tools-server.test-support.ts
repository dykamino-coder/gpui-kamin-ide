import { Hono } from 'hono'
import { vi } from 'vitest'
import type { PtySession } from '../types/pty'

const mocks = vi.hoisted(() => ({ sessions: new Map<string, unknown>(), emit: vi.fn() }))
export { mocks }
vi.mock('./session-manager', () => ({ getSession: (id: string) => mocks.sessions.get(id), sendMcpCall: vi.fn() }))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: mocks.emit } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))

import { handleMcpGet, handleMcpRequest } from './mcp-http-handler'

/** In memory: no listener and no CLI are started. */
export const app = new Hono().post('/mcp/:sessionId', handleMcpRequest).get('/mcp/:sessionId', handleMcpGet)

export function makeSession(id: string): PtySession {
  const session = {
    id,
    mcpToken: `token-${id}`,
    mcpInitialized: false,
    mcpCallCount: 0,
    mcpLastError: null,
    mcpLog: [],
    lastActivityAt: new Date(0),
    registeredTools: [],
    registeredResources: [],
    registeredResourceTemplates: [],
    registeredPrompts: [],
  } as unknown as PtySession
  mocks.sessions.set(id, session)
  return session
}
