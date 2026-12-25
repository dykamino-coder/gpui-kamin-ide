// A live session's catalog changes under a running engine: a tool is added,
// renamed, removed, or the reattaching client declares another host. For every
// engine the gateway must list what it offers now, refuse a call through a
// stale schema, and announce each real change exactly once. The tool schema
// counters (#1895) are the assertion surface. In-memory gateway, fake engine.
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
import { announceCatalogChange, catalogFingerprint } from './mcp-catalog-change'
import { normalizeHostDeclaration } from './host-declaration'
import { toolSchemaCounters } from './tool-schema-counters'

const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
let session: PtySession
let id = 0

function request(method: string, params: Record<string, unknown> = {}) {
  return app.request('/mcp/catalog', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      authorization: 'Bearer catalog-token',
      'MCP-Protocol-Version': '2025-11-25',
      'Mcp-Method': method,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  })
}
const listed = async () =>
  ((await (await request('tools/list')).json()).result.tools as Array<{ name: string }>).map((t) => t.name)
const call = async (name: string) => (await request('tools/call', { name, arguments: {} })).status
const tool = (name: string, description = 'An external tool') => ({
  name,
  description,
  inputSchema: { type: 'object' },
})
const host = (tools: string[]) => normalizeHostDeclaration({ tools, platform: 'linux', place: 'workspace' })

describe.each(['claude', 'codex', 'antigravity'] as const)('%s: the catalog changes mid-session', (engine) => {
  beforeEach(async () => {
    session = {
      id: 'catalog',
      engine,
      mcpToken: 'catalog-token',
      mcpInitialized: false,
      mcpLastError: null,
      mcpLog: [],
      mcpCallCount: 0,
      lastActivityAt: new Date(),
      registeredTools: [],
      host: host(['Read', 'Write', 'Edit', 'Bash']),
    } as unknown as PtySession
    mocks.getSession.mockReturnValue(session)
    await request('initialize')
    session.mcpInitialized = true
  })

  it('lists an added, renamed and removed tool at once and refuses each stale name', async () => {
    const base = await listed()
    expect(base).toContain('Bash')
    const changed = () => toolSchemaCounters(session).listChanged

    expect(replaceRegisteredTools(session, [tool('ext_a')], 'added')).toBe(true)
    expect(changed()).toBe(1)
    expect(await listed()).toEqual([...base, 'ext_a'])

    expect(replaceRegisteredTools(session, [tool('ext_b')], 'renamed')).toBe(true)
    expect(changed()).toBe(2)
    expect(await listed()).toEqual([...base, 'ext_b'])
    expect(await call('ext_a')).toBe(400)

    // A changed description is a change; the same snapshot again is not.
    expect(replaceRegisteredTools(session, [tool('ext_b', 'Reworded')], 'described')).toBe(true)
    expect(replaceRegisteredTools(session, [tool('ext_b', 'Reworded')], 'same')).toBe(false)
    expect(changed()).toBe(3)

    expect(replaceRegisteredTools(session, [], 'removed')).toBe(true)
    expect(await listed()).toEqual(base)
    expect(await call('ext_b')).toBe(400)
    expect(toolSchemaCounters(session)).toMatchObject({ listChanged: 4, refused: 2 })
  })

  it('announces a reattach that changes the host and the tools once, and an unchanged one not at all', async () => {
    replaceRegisteredTools(session, [tool('ext_a')], 'added')
    const before = await listed()
    // The client comes back on a host without a shell, with another tool set.
    let catalog = catalogFingerprint(session)
    session.host = host(['Read', 'Write', 'Edit'])
    session.registeredTools = [tool('ext_c')]
    expect(announceCatalogChange(session, catalog, 'reattach')).toBe(true)
    expect(toolSchemaCounters(session).listChanged).toBe(2)
    const after = await listed()
    expect(after).toEqual(before.filter((name) => name !== 'Bash' && name !== 'ext_a').concat('ext_c'))
    expect(await call('Bash')).toBe(400)
    expect(await call('ext_a')).toBe(400)

    catalog = catalogFingerprint(session)
    session.host = host(['Read', 'Write', 'Edit'])
    session.registeredTools = [tool('ext_c')]
    expect(announceCatalogChange(session, catalog, 'reattach')).toBe(false)
    expect(toolSchemaCounters(session)).toMatchObject({ listChanged: 2, refused: 2 })
  })
})
