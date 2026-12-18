// The host's MCP start diagnostics hear from the Bridge server: the session
// took its external tools (registered) and its engine listed them (published).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), getSessionWs: vi.fn(), sendToClient: vi.fn() }))
vi.mock('./session-manager', () => ({
  getSession: mocks.getSession,
  sendMcpCall: vi.fn(),
  deleteSessionByConversationId: vi.fn(),
}))
vi.mock('./session-ws', () => ({ getSessionWs: mocks.getSessionWs }))
vi.mock('./session-io', () => ({ sendToClient: mocks.sendToClient }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))

import { handleMcpRequest } from './mcp-http-handler'
import { handleMcpRegisterExternalTools } from './session-ws-configuration-handlers'

let session: PtySession
const ws = { readyState: 1 }
const echo = { name: 'sample__echo', description: 'Echo', inputSchema: { type: 'object' } }

beforeEach(() => {
  vi.clearAllMocks()
  session = {
    id: 'frames',
    mcpToken: 'frames-token',
    mcpInitialized: true,
    mcpLastError: null,
    mcpLog: [],
    mcpCallCount: 0,
    lastActivityAt: new Date(),
    registeredTools: [],
  } as unknown as PtySession
  mocks.getSession.mockReturnValue(session)
  mocks.getSessionWs.mockReturnValue(ws)
})

describe('mcp:external-tools frames', () => {
  it('answers a registration with the tools the session took', async () => {
    await handleMcpRegisterExternalTools(
      { ws, authenticatedSessionId: 'frames' } as never,
      { type: 'mcp:register-external-tools', tools: [echo] } as never,
    )
    expect(mocks.sendToClient).toHaveBeenCalledWith(ws, {
      type: 'mcp:external-tools',
      stage: 'registered',
      tools: ['sample__echo'],
    })
  })

  it('tells the host when the engine lists its tools', async () => {
    session.registeredTools = [echo] as never
    const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
    const response = await app.request('/mcp/frames', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        authorization: 'Bearer frames-token',
        'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    expect(response.status).toBe(200)
    expect(mocks.sendToClient).toHaveBeenCalledWith(ws, {
      type: 'mcp:external-tools',
      stage: 'published',
      tools: ['sample__echo'],
    })
  })
})
