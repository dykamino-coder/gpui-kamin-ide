import { describe, expect, it } from 'vitest'
import { MCP_TOOLS } from '@kamin/bridge-contracts/mcp-tools'
import { bridgeMcpThreadConfig } from '../codex/config-toml'
import { antigravityToolLoading } from '../pty/antigravity-eager-tools'
import { INTERACTIVE_TOOLS } from '../pty/interactive-tools'
import { sessionToolCatalog, type CatalogSource } from '../pty/mcp-session-catalog'
import {
  claudeToolSchemaEnv,
  codexBridgeDeferral,
  CODEX_CORE_TOOLS,
  CORE_TOOLS,
  readToolSchemaMode,
  upFrontTool,
  type ToolSchemaMode,
} from './tool-schemas'

const MODES: ToolSchemaMode[] = ['lazy', 'eager']
const host = { tools: MCP_TOOLS.map((tool) => tool.name), platform: 'linux', place: 'the stand' }
const external = Array.from({ length: 5 }, (_, i) => ({
  name: `ext_${i}`,
  description: 'An external tool',
  inputSchema: { type: 'object', properties: {} },
}))
const source = { registeredTools: external, host, engine: 'antigravity' } as unknown as CatalogSource

describe('BRIDGE_TOOL_SCHEMAS', () => {
  it('is lazy unless it says eager, and refuses anything else', () => {
    expect(readToolSchemaMode(undefined)).toBe('lazy')
    expect(readToolSchemaMode('')).toBe('lazy')
    expect(readToolSchemaMode('lazy')).toBe('lazy')
    expect(readToolSchemaMode('eager')).toBe('eager')
    expect(() => readToolSchemaMode('all')).toThrow(/lazy" or "eager/)
  })

  it('Claude: eager turns the CLI tool search off; lazy leaves the CLI default', () => {
    expect(claudeToolSchemaEnv('lazy')).toEqual({})
    expect(claudeToolSchemaEnv('eager')).toEqual({ ENABLE_TOOL_SEARCH: 'false' })
  })

  it('Codex: the same tools in both modes; the core set is never deferred, eager takes the rest out of the deferred set', () => {
    const configs = MODES.map(
      (schemas) => bridgeMcpThreadConfig({ url: 'http://127.0.0.1:3456/mcp/e', token: 't', schemas }) as any,
    )
    for (const cfg of configs) {
      expect(cfg.mcp_servers.bridge.enabled_tools).toEqual([...CODEX_CORE_TOOLS])
      expect(cfg.mcp_servers.bridge_more.disabled_tools).toEqual([...INTERACTIVE_TOOLS, ...CODEX_CORE_TOOLS])
      expect(cfg.mcp_servers.bridge_interactive.enabled_tools).toEqual([...INTERACTIVE_TOOLS])
      // The core set, questions and plan transitions are up front in both modes.
      expect(cfg.mcp_servers.bridge.omit_tools_from).toEqual(['deferred'])
      expect(cfg.mcp_servers.bridge_interactive.omit_tools_from).toEqual(['deferred'])
    }
    expect(configs[0].mcp_servers.bridge_more.omit_tools_from).toBeUndefined()
    expect(configs[1].mcp_servers.bridge_more.omit_tools_from).toEqual(['deferred'])
    expect(codexBridgeDeferral('lazy')).toEqual({})
  })

  it('names one up-front set for every engine: the core, history and interactive tools', () => {
    expect([...CORE_TOOLS]).toEqual([
      'Read',
      'Write',
      'Edit',
      'Glob',
      'Grep',
      'Bash',
      'PowerShell',
      'project_sessions_list',
      'project_session_subagents',
      'project_session_read',
    ])
    expect(CODEX_CORE_TOOLS).toEqual(new Set([...CORE_TOOLS, 'ListWorkspaceSkills', 'TodoList']))
    for (const name of [...CORE_TOOLS, ...INTERACTIVE_TOOLS]) expect(upFrontTool(name)).toBe(true)
    for (const name of ['LspHover', 'NotebookEdit', 'WebFetch', 'TodoWrite', 'ext_0'])
      expect(upFrontTool(name)).toBe(false)
  })

  it('Antigravity: both modes cover the whole catalog; eager loads all of it up front', () => {
    const catalog = sessionToolCatalog(source).tools.map((tool) => tool.name)
    const lazy = antigravityToolLoading(source, 'lazy')
    const eager = antigravityToolLoading(source, 'eager')
    for (const loading of [lazy, eager]) {
      expect([...loading.eager, ...loading.onDemand].sort()).toEqual([...catalog].sort())
      for (const name of catalog) if (upFrontTool(name)) expect(loading.eager).toContain(name)
    }
    expect(lazy.onDemand).toContain('LspHover')
    expect(lazy.onDemand).toContain('ext_0')
    expect(eager).toEqual({ eager: catalog, onDemand: [] })
  })
})
