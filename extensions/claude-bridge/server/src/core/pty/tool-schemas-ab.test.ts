// Task 6 A/B on a fake engine: the real MCP gateway in memory (no listener, no
// CLI), a client that lists the tools as each engine would, and the schemas
// each engine puts in the model's first request in each BRIDGE_TOOL_SCHEMAS
// mode. Deferred tools count by name only, as the engines list them.
// TOOL_SCHEMA_AB=1 prints the table (bytes, tokens ≈ bytes/4, tools/list ms).
// Model-side latency (the extra search step lazy needs for a rare tool) is
// measured only by the live A/B.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'
import { MCP_TOOLS } from '@kamin/bridge-contracts/mcp-tools'
import { antigravityToolLoading } from './antigravity-eager-tools'
import { bridgeMcpThreadConfig } from '../codex/config-toml'
import { INTERACTIVE_TOOLS } from './interactive-tools'
import type { ToolSchemaMode } from '../config/tool-schemas'
import { engineDescriptor } from '../engine/engines'
import { SUBAGENT_PROGRESS } from './session-tool-guidance'
import { sessionInstructions } from './session-instructions'

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }))
vi.mock('./session-manager', () => ({ getSession: mocks.getSession, sendMcpCall: vi.fn() }))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))

import { handleMcpRequest } from './mcp-http-handler'

type Tool = { name: string; description?: string; inputSchema?: unknown; _meta?: Record<string, unknown> }
type Engine = 'claude' | 'codex' | 'antigravity'

const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
const host = { tools: MCP_TOOLS.map((tool) => tool.name), platform: 'linux', place: 'the stand' }
let session: PtySession

function call(method: string, id: number) {
  return app.request('/mcp/ab', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      authorization: 'Bearer ab-token',
      'MCP-Protocol-Version': '2025-11-25',
      'Mcp-Method': method,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params: {} }),
  })
}

async function listTools(): Promise<{ tools: Tool[]; ms: number[] }> {
  await call('initialize', 1)
  const ms: number[] = []
  let tools: Tool[] = []
  for (let i = 0; i < 25; i++) {
    const start = performance.now()
    tools = (await (await call('tools/list', 2 + i)).json()).result.tools
    ms.push(performance.now() - start)
  }
  return { tools, ms }
}

/** The tools whose full schema an engine declares in the first request. */
function upFront(engine: Engine, mode: ToolSchemaMode, tools: Tool[], codeModeOnly: boolean): Set<string> {
  if (engine === 'antigravity') return new Set(antigravityToolLoading(session, mode).eager)
  if (engine === 'claude')
    return new Set(tools.filter((tool) => mode === 'eager' || tool._meta?.['anthropic/alwaysLoad']).map((t) => t.name))

  // Apply the same allow/deny lists as the actual Codex thread, including external tools.
  const options = { url: 'http://127.0.0.1/mcp/ab', token: 'ab-token', schemas: mode, codeModeOnly }
  type Server = { enabled_tools?: string[]; disabled_tools?: string[]; omit_tools_from?: string[] }
  const servers = Object.values(bridgeMcpThreadConfig(options).mcp_servers as Record<string, Server>)
  const declared = new Set<string>()
  for (const { name } of tools) {
    const owners = servers.filter(
      (server) =>
        (!server.enabled_tools || server.enabled_tools.includes(name)) && !server.disabled_tools?.includes(name),
    )
    expect(owners, name).toHaveLength(1)
    if (owners[0]!.omit_tools_from?.includes('deferred')) declared.add(name)
  }
  return declared
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!

beforeEach(() => {
  session = {
    id: 'ab',
    mcpToken: 'ab-token',
    mcpInitialized: false,
    mcpLastError: null,
    mcpLog: [],
    mcpCallCount: 0,
    lastActivityAt: new Date(),
    registeredTools: [{ name: 'ext_lookup', description: 'Look up a record', inputSchema: { type: 'object' } }],
    host,
  } as unknown as PtySession
  mocks.getSession.mockReturnValue(session)
})

describe('tool schema A/B on a fake engine', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s declares startup calls immediately and defers conditional progress checks',
    async (engine) => {
      session.engine = engine
      const { tools } = await listTools()
      const first = upFront(engine, 'lazy', tools, false)
      const instructions = sessionInstructions({ cwd: '/project', host, transcriptMirrorDir: '/mirror' }, engine)
      const naming = engineDescriptor(engine).mcpTool
      const named = new Set<string>()
      for (const [reference] of instructions.matchAll(/\bmcp__[\w-]+\*?|\bmcp_bridge_\w+\*?/g)) {
        const name = naming.tool(reference)
        if (name && !name.endsWith('*')) named.add(name)
      }
      expect(SUBAGENT_PROGRESS.when).toBe('conditional')
      const conditional = SUBAGENT_PROGRESS.tools
      for (const name of conditional) {
        expect(named).toContain(name)
        expect(tools.some((tool) => tool.name === name)).toBe(true)
        expect(first, name).not.toContain(name)
      }
      if (engine === 'codex') expect(named).toContain('TodoList')
      expect(named.has('ListWorkspaceSkills')).toBe(engine !== 'claude')
      expect(tools.some((tool) => tool.name === 'ListWorkspaceSkills')).toBe(engine !== 'claude')
      expect(first.has('ListWorkspaceSkills')).toBe(engine !== 'claude')
      expect([...named].filter((name) => !conditional.includes(name) && !first.has(name))).toEqual([])
    },
  )

  it('eager declares every schema; lazy declares the interactive ones and names the rest', async () => {
    const rows: string[] = []
    for (const [engine, codeModeOnly] of [
      ['claude', false],
      ['codex', false],
      ['codex', true],
      ['antigravity', false],
    ] as const) {
      const label = engine === 'codex' ? (codeModeOnly ? 'codex code' : 'codex direct') : engine
      session.engine = engine
      const { tools, ms } = await listTools()
      const names = tools.map((tool) => tool.name)
      const result: Record<ToolSchemaMode, number> = { lazy: 0, eager: 0 }
      for (const mode of ['lazy', 'eager'] as const) {
        expect(names).toContain('ext_lookup')
        const full = upFront(engine, mode, tools, codeModeOnly)
        if (mode === 'eager') expect(full).toEqual(new Set(names))
        else expect(full).not.toContain('ext_lookup')
        for (const name of INTERACTIVE_TOOLS) if (names.includes(name)) expect(full).toContain(name)
        const declared = tools.filter((tool) => full.has(tool.name))
        const named = tools.filter((tool) => !full.has(tool.name)).map((tool) => tool.name)
        const schemaBytes = bytes(
          declared.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        )
        result[mode] = schemaBytes + bytes(named)
        rows.push(
          `| ${label} | ${mode} | ${declared.length} | ${schemaBytes} | ${named.length} | ${(result[mode] / 1024).toFixed(1)} | ${Math.round(result[mode] / 4)} | ${median(ms).toFixed(2)} |`,
        )
      }
      expect(result.lazy).toBeLessThan(result.eager)
    }
    if (process.env.TOOL_SCHEMA_AB === '1')
      console.log(
        [
          '| Engine | Mode | Schemas up front | Schema bytes | Named only | KiB | ≈ tokens | tools/list ms (median of 25) |',
          '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
          ...rows,
        ].join('\n'),
      )
  })
})
