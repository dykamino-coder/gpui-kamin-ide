// The user-tools server answers each engine's initialize with a revision it
// speaks (the same when supported, otherwise its newest), never an echo, and
// records the negotiated revision in the session's MCP request log.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'
import { MCP_HANDSHAKE_REVISIONS, MCP_SERVER_STATELESS_REVISION } from '@kamin/bridge-contracts/mcp-revisions'

const mocks = vi.hoisted(() => ({ sessions: new Map<string, unknown>() }))
vi.mock('./session-manager', () => ({ getSession: (id: string) => mocks.sessions.get(id), sendMcpCall: vi.fn() }))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))

import { handleMcpRequest } from './mcp-http-handler'

const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)

function makeSession(id: string): PtySession {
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

async function initialize(params: Record<string, unknown>) {
  const res = await app.request('/mcp/s1', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer token-s1' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params }),
  })
  return ((await res.json()) as { result: { protocolVersion: string } }).result.protocolVersion
}

beforeEach(() => mocks.sessions.clear())

describe('MCP revision negotiation (user-tools server)', () => {
  it.each(MCP_HANDSHAKE_REVISIONS)('answers a supported %s with the same revision and logs it', async (revision) => {
    const session = makeSession('s1')
    expect(await initialize({ protocolVersion: revision })).toBe(revision)
    expect(session.mcpProtocolVersion).toBe(revision)
    expect(session.mcpLog.at(-1)).toMatchObject({
      method: 'initialize',
      protocolVersion: revision,
      requestedVersion: revision,
    })
  })

  it('answers an unknown or stateless-era revision with its newest handshake revision, not an echo', async () => {
    const newest = MCP_HANDSHAKE_REVISIONS.at(-1)
    for (const requested of ['2099-01-01', MCP_SERVER_STATELESS_REVISION, 'not-a-version']) {
      const session = makeSession('s1')
      expect(await initialize({ protocolVersion: requested })).toBe(newest)
      expect(session.mcpLog.at(-1)).toMatchObject({ protocolVersion: newest, requestedVersion: requested })
    }
  })

  it('reads an initialize without a version as the first revision', async () => {
    makeSession('s1')
    expect(await initialize({})).toBe(MCP_HANDSHAKE_REVISIONS[0])
  })
})
