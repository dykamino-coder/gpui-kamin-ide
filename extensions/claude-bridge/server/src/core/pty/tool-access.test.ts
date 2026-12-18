import 'reflect-metadata'
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { bridgeToolGate } from './antigravity-tool-gate'
import { sessionToolCatalog } from './mcp-session-catalog'
import { MCP_TOOLS } from '@kamin/bridge-contracts/mcp-tools'

const names = MCP_TOOLS.map((tool) => tool.name)

function fixture() {
  return {
    engine: 'antigravity',
    registeredTools: ['ClientLookup', 'Read', 'ListWorkspaceSkills'].map((name) => ({
      name,
      description: 'external',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    })),
    host: { platform: 'linux', place: 'workspace', tools: [...names] },
    launchConfig: { permissionMode: 'plan' },
  } as unknown as PtySession
}

function check(session: PtySession, name: string) {
  return bridgeToolGate(session, { name: 'mcp_bridge_' + name }, 'bridge', '/schemas', 'read only')
}

it('matches tools/list and its internal hints across host, engine and registration changes', () => {
  const session = fixture()
  const all = [
    ...names,
    'ClientLookup',
    'ListWorkspaceSkills',
    'EnterPlanMode',
    'ExitPlanMode',
    'project_session_read',
    'unknown',
  ]
  for (const engine of ['antigravity', 'codex', 'claude'] as const) {
    session.engine = engine
    for (const tools of [names, ['Read'], ['Write'], []]) {
      session.host!.tools = tools
      const catalog = sessionToolCatalog(session).tools
      for (const name of all) {
        const tool = catalog.find((t) => t.name === name) as { annotations?: { readOnlyHint?: boolean } } | undefined
        const gate = check(session, name)
        expect(gate.decision, name).toBe(tool?.annotations?.readOnlyHint ? 'auto_approve' : 'deny')
        expect(!!gate.planRefused, name).toBe(!!tool && !tool.annotations?.readOnlyHint)
      }
    }
  }
  session.registeredTools = []
  expect(check(session, 'ClientLookup').planRefused).toBeUndefined()
})

it('does not render unrelated schemas when checking permission', () => {
  const session = fixture()
  const get = vi.fn(() => ({}))
  Object.defineProperty(session.registeredTools[0]!, 'inputSchema', { get })
  expect(check(session, 'Read').decision).toBe('auto_approve')
  expect(get).not.toHaveBeenCalled()
})

it.runIf(process.env.BRIDGE_GATE_BENCH === '1')('times permission checks in a full host catalog', () => {
  const session = fixture()
  const start = performance.now()
  let allowed = 0
  for (let i = 0; i < 1000; i++) if (check(session, i % 2 ? 'Read' : 'Write').decision === 'auto_approve') allowed++
  console.log(JSON.stringify({ gateMs: performance.now() - start, allowed }))
  expect(allowed).toBe(500)
})
