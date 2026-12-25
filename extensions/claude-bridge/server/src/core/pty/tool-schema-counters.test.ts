// In-memory gateway only: no listener, no CLI. A fake engine lists the tools,
// calls a tool the session does not offer, and the catalog changes once.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }))
vi.mock('./session-manager', () => ({ getSession: mocks.getSession, sendMcpCall: vi.fn() }))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))

import { handleMcpRequest } from './mcp-http-handler'
import { replaceRegisteredTools } from './mcp-tool-notify'
import { toolSchemaCounters } from './tool-schema-counters'

const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
let session: PtySession

function call(method: string, id: number, params: Record<string, unknown> = {}) {
  return app.request('/mcp/counted', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      authorization: 'Bearer counted-token',
      'MCP-Protocol-Version': '2025-11-25',
      'Mcp-Method': method,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  })
}

beforeEach(() => {
  session = {
    id: 'counted',
    mcpToken: 'counted-token',
    mcpInitialized: false,
    mcpLastError: null,
    mcpLog: [],
    mcpCallCount: 0,
    lastActivityAt: new Date(),
    registeredTools: [],
  } as unknown as PtySession
  mocks.getSession.mockReturnValue(session)
})

describe('tool schema counters', () => {
  it('start at zero for a session the gateway has not served', () => {
    expect(toolSchemaCounters(session)).toEqual({
      listings: 0,
      listedBytes: 0,
      lastListBytes: 0,
      listChanged: 0,
      refused: 0,
    })
  })

  it('count listings with their size, list changes and refused calls', async () => {
    await call('initialize', 1)
    const first = await (await call('tools/list', 2)).json()
    const bytes = Buffer.byteLength(JSON.stringify(first.result.tools))
    expect(toolSchemaCounters(session)).toMatchObject({ listings: 1, listedBytes: bytes, lastListBytes: bytes })

    const tool = { name: 'ext_tool', description: 'An external tool', inputSchema: { type: 'object' } }
    expect(replaceRegisteredTools(session, [tool], 'test')).toBe(true)
    expect(replaceRegisteredTools(session, [tool], 'same snapshot')).toBe(false)
    const second = await (await call('tools/list', 3)).json()
    const grown = Buffer.byteLength(JSON.stringify(second.result.tools))
    expect(grown).toBeGreaterThan(bytes)

    expect((await call('tools/call', 4, { name: 'not_offered', arguments: {} })).status).toBe(400)
    expect(toolSchemaCounters(session)).toEqual({
      listings: 2,
      listedBytes: bytes + grown,
      lastListBytes: grown,
      listChanged: 1,
      refused: 1,
    })
  })
})
