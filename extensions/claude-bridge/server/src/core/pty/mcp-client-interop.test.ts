// KaminIDE's MCP client against the Bridge user-tools server, over a real HTTP
// listener: both sides of the same product meet on the newest revision. The
// client probes server/discover, agrees 2026-07-28 with no initialize and no
// session, and a tool call with its headers and _meta passes the server's
// validation. A client pinned to the handshake era still gets the session path.
// No Claude process or Bridge listener is started; the host side is mocked.
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { MCP_CLIENT_OFFER, MCP_SERVER_STATELESS_REVISION } from '@kamin/bridge-contracts/mcp-revisions'
import type { PtySession } from '../types/pty'

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), sendMcpCall: vi.fn(), emit: vi.fn() }))
vi.mock('./session-manager', () => ({ getSession: mocks.getSession, sendMcpCall: mocks.sendMcpCall }))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: mocks.emit } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))

const { serve } = await import('@hono/node-server')
const { handleMcpRequest } = await import('./mcp-http-handler')
const { connectHttp, callHttpTool } = await import('@kamin/bridge-host/main/mcp/transports/http')
type TransportContext = Parameters<typeof connectHttp>[0]
type McpServerState = NonNullable<ReturnType<TransportContext['servers']['get']>>

let listener: ReturnType<typeof serve> | undefined
let session: PtySession

beforeEach(() => {
  vi.clearAllMocks()
  session = {
    id: 'interop',
    mcpToken: 'interop-token',
    mcpInitialized: false,
    mcpLastError: null,
    mcpLog: [],
    mcpCallCount: 0,
    lastActivityAt: new Date(),
    registeredTools: [
      {
        name: 'kamin_echo',
        description: 'Echo',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      },
    ],
  } as unknown as PtySession
  mocks.getSession.mockReturnValue(session)
  mocks.sendMcpCall.mockImplementation(async (_sid: string, _name: string, input: { text?: string }) => ({
    content: [{ type: 'text', text: `echo:${input.text}` }],
  }))
})

afterEach(
  () =>
    new Promise<void>((resolve) => {
      if (!listener) return resolve()
      listener.close(() => resolve())
      listener = undefined
    }),
)

async function bridgeServer() {
  const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
  listener = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((resolve) => listener!.once('listening', () => resolve()))
  return `http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp/interop`
}

function client(url: string, preset: Partial<McpServerState> = {}) {
  const state = {
    config: { id: 'bridge', name: 'bridge-user-tools', type: 'http', url, enabled: true },
    status: 'connecting',
    tools: [],
    toolSchemas: new Map(),
    resources: [],
    resourceTemplates: [],
    prompts: [],
    capabilities: {},
    pendingRequests: new Map(),
    nextRequestId: 1,
    inputBuffer: '',
    testLog: [],
    ...preset,
  } as unknown as McpServerState
  const logs: string[] = []
  const ctx = {
    servers: new Map([['bridge', state]]),
    appendLog: (_id: string, _level: string, message: string) => logs.push(message),
    notifyChanged: () => {},
    onToolsChanged: null,
    buildHttpHeaders: async () => ({ authorization: 'Bearer interop-token' }),
    handleServerMessage: () => {},
  } as unknown as TransportContext
  return { ctx, state, logs }
}

describe('KaminIDE MCP client against the Bridge user-tools server', () => {
  it('agrees the stateless revision and calls a tool through the modern path', async () => {
    const { ctx, state, logs } = client(await bridgeServer())
    await connectHttp(ctx, 'bridge')
    expect(state.protocolVersion).toBe(MCP_SERVER_STATELESS_REVISION)
    expect(state.httpSessionId).toBeUndefined()
    expect(state.tools).toContain('kamin_echo')
    expect(logs.join('\n')).toContain(`protocol ${MCP_SERVER_STATELESS_REVISION} (stateless)`)
    expect(await callHttpTool(ctx, 'bridge', 'kamin_echo', { text: 'hi' })).toMatchObject({
      content: [{ text: 'echo:hi' }],
    })
    // The server took every request on its modern path: no initialize, the revision on each log entry.
    expect(session.mcpLog.map((entry) => entry.method)).not.toContain('initialize')
    expect(session.mcpLog.every((entry) => entry.protocolVersion === MCP_SERVER_STATELESS_REVISION)).toBe(true)
    expect(session.mcpLastError).toBeNull()
  })

  it('a client that already found this server handshake-only agrees the newest handshake revision with a session', async () => {
    const url = await bridgeServer()
    const { ctx, state } = client(url, { mcpHandshakeOnly: JSON.stringify(['http', url, undefined, undefined]) })
    await connectHttp(ctx, 'bridge')
    expect(state.protocolVersion).toBe(MCP_CLIENT_OFFER)
    expect(state.httpSessionId).toBe('interop')
    expect(await callHttpTool(ctx, 'bridge', 'kamin_echo', { text: 'old' })).toMatchObject({
      content: [{ text: 'echo:old' }],
    })
  })
})
