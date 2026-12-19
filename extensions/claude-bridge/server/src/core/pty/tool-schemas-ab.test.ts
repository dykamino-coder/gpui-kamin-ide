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
import { INTERACTIVE_TOOLS } from './interactive-tools'
import type { ToolSchemaMode } from '../config/tool-schemas'

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }))
vi.mock('./session-manager', () => ({ getSession: mocks.getSession, sendMcpCall: vi.fn() }))
vi.mock('./session-ws', () => ({ getSessionWs: vi.fn() }))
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
function upFront(engine: Engine, mode: ToolSchemaMode, tools: Tool[]): Set<string> {
  if (mode === 'eager') return new Set(tools.map((tool) => tool.name))
  if (engine === 'claude')
    return new Set(tools.filter((tool) => tool._meta?.['anthropic/alwaysLoad']).map((t) => t.name))
  if (engine === 'codex') return new Set(tools.filter((tool) => INTERACTIVE_TOOLS.has(tool.name)).map((t) => t.name))
  return new Set(antigravityToolLoading(session, mode).eager)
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
    registeredTools: [],
    host,
  } as unknown as PtySession
  mocks.getSession.mockReturnValue(session)
})

describe('tool schema A/B on a fake engine', () => {
  it('eager declares every schema; lazy declares the interactive ones and names the rest', async () => {
    const rows: string[] = []
    for (const engine of ['claude', 'codex', 'antigravity'] as const) {
      session.engine = engine
      const { tools, ms } = await listTools()
      const names = tools.map((tool) => tool.name)
      const result: Record<ToolSchemaMode, number> = { lazy: 0, eager: 0 }
      for (const mode of ['lazy', 'eager'] as const) {
        const full = upFront(engine, mode, tools)
        for (const name of INTERACTIVE_TOOLS) if (names.includes(name)) expect(full).toContain(name)
        const declared = tools.filter((tool) => full.has(tool.name))
        const named = tools.filter((tool) => !full.has(tool.name)).map((tool) => tool.name)
        result[mode] =
          bytes(declared.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))) +
          bytes(named)
        rows.push(
          `| ${engine} | ${mode} | ${declared.length} | ${named.length} | ${(result[mode] / 1024).toFixed(1)} | ${Math.round(result[mode] / 4)} | ${median(ms).toFixed(2)} |`,
        )
      }
      expect(result.lazy).toBeLessThan(result.eager)
    }
    if (process.env.TOOL_SCHEMA_AB === '1')
      console.log(
        [
          '| Engine | Mode | Schemas up front | Named only | KiB | ≈ tokens | tools/list ms (median of 25) |',
          '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
          ...rows,
        ].join('\n'),
      )
  })
})
