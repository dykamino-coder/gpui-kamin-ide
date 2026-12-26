import { describe, expect, it } from 'vitest'
import {
  AGENT_ENGINES,
  engineDescriptor,
  engineDisplayName,
  engineOrLegacy,
  gatewayToolFor,
  isAgentEngineId,
  parseEngineId,
  requestedEngine,
  UnknownEngineError,
} from './engines'
import { storedDefaultEngine } from './agent-preferences'
import { parseEngineFilter } from '../stats/engine-filter'
import { CODEX_TOOL_NAMING, codexBridgeServer } from '../codex/bridge-servers'

describe('engine registry', () => {
  it.each(AGENT_ENGINES)('describes the command catalog for %s', (engine) => {
    const commands = engineDescriptor(engine).chat.slashCommands
    expect(Array.isArray(commands)).toBe(true)
    expect(new Set(commands.map((command) => command.name)).size).toBe(commands.length)
  })

  it('describes the Codex context compaction command', () => {
    expect(engineDescriptor('codex').chat.slashCommands.map((command) => command.name)).toContain('/compact')
  })

  it('registers Antigravity as runnable but off until an administrator enables it', () => {
    expect(engineDescriptor('antigravity')).toMatchObject({ runnable: true, defaultEnabled: false })
    expect(engineDescriptor('antigravity').mcpTool.name('Read')).toBe('mcp_bridge_Read')
  })
  it('lists the registered engines with their names and tool prefixes', () => {
    expect(AGENT_ENGINES).toEqual(['claude', 'codex', 'antigravity'])
    expect(engineDisplayName('claude')).toBe('Claude')
    expect(engineDisplayName('codex')).toBe('ChatGPT')
    expect(engineDescriptor('claude').mcpTool.name('Read')).toBe('mcp__user-tools__Read')
    // Codex: by the server that serves the tool (codex/bridge-servers.ts).
    expect(['Read', 'LspHover', 'AskUserQuestion'].map(engineDescriptor('codex').mcpTool.name)).toEqual([
      'mcp__bridge__Read',
      'mcp__bridge_more__LspHover',
      'mcp__bridge_interactive__AskUserQuestion',
    ])
  })

  it('keeps Antigravity accounting separate from Claude', () => {
    expect(parseEngineFilter('antigravity')).toBe('antigravity')
  })

  it('accepts only registered ids, not inherited object keys', () => {
    expect(isAgentEngineId('codex')).toBe(true)
    expect(isAgentEngineId('gpt')).toBe(false)
    expect(isAgentEngineId('toString')).toBe(false)
    expect(isAgentEngineId(undefined)).toBe(false)
  })

  it('tells absent, known and unknown engine ids apart', () => {
    expect(parseEngineId(undefined)).toEqual({ kind: 'absent' })
    expect(parseEngineId(null)).toEqual({ kind: 'absent' })
    expect(parseEngineId('codex')).toEqual({ kind: 'known', engine: 'codex' })
    expect(parseEngineId('future-engine')).toEqual({ kind: 'unknown', value: 'future-engine' })
    expect(parseEngineId(7)).toEqual({ kind: 'unknown', value: '7' })
    expect(parseEngineId('a\nb'.repeat(40))).toEqual({ kind: 'unknown', value: 'a?b'.repeat(40).slice(0, 64) })
  })

  it('reads absent stored engines as legacy Claude and refuses unknown ones', () => {
    expect(engineOrLegacy(undefined)).toBe('claude')
    expect(engineOrLegacy('codex')).toBe('codex')
    expect(() => engineOrLegacy('future-engine')).toThrow(UnknownEngineError)
    expect(() => engineOrLegacy('future-engine')).toThrow('Unknown agent engine "future-engine"')
  })

  it('takes a client engine request as none, a registered engine, or a refusal', () => {
    expect(requestedEngine(undefined)).toBeUndefined()
    expect(requestedEngine('claude')).toBe('claude')
    expect(() => requestedEngine('gemini')).toThrow(UnknownEngineError)
  })

  it('falls back to the default main agent only for a preference', () => {
    expect(storedDefaultEngine(undefined)).toBe('claude')
    expect(storedDefaultEngine('codex')).toBe('codex')
    expect(storedDefaultEngine('future-engine')).toBe('claude')
  })
})

describe('Codex Bridge servers', () => {
  it('names a tool by the server that serves it: core, interactive, everything else', () => {
    expect(['Bash', 'AskUserQuestion', 'LspHover', 'ext_0'].map(codexBridgeServer)).toEqual([
      'bridge',
      'bridge_interactive',
      'bridge_more',
      'bridge_more',
    ])
  })

  it('reads every server name as the gateway tool, a thread from before the split included', () => {
    for (const name of ['mcp__bridge__LspHover', 'mcp__bridge_more__LspHover'])
      expect(CODEX_TOOL_NAMING.tool(name)).toBe('LspHover')
    expect(CODEX_TOOL_NAMING.tool('mcp__bridge_interactive__AskUserQuestion')).toBe('AskUserQuestion')
    expect(CODEX_TOOL_NAMING.tool('mcp__github__list_issues')).toBeUndefined()
    expect(CODEX_TOOL_NAMING.tool('mcp__bridge__')).toBeUndefined()
  })

  it('carries a recorded call across engines under the current names', () => {
    expect(gatewayToolFor('mcp__user-tools__LspHover', 'codex')).toBe('mcp__bridge_more__LspHover')
    expect(gatewayToolFor('mcp__user-tools__Read', 'codex')).toBe('mcp__bridge__Read')
    expect(gatewayToolFor('mcp__bridge__LspHover', 'codex')).toBe('mcp__bridge_more__LspHover')
    expect(gatewayToolFor('mcp__bridge_more__LspHover', 'claude')).toBe('mcp__user-tools__LspHover')
    expect(gatewayToolFor('mcp__bridge_interactive__AskUserQuestion', 'antigravity')).toBe('mcp_bridge_AskUserQuestion')
  })

  it('renames the tools of a text written for Claude, and the family in prose', () => {
    const text =
      'Use mcp__user-tools__Read, then mcp__user-tools__project_session_read; never prefix others with `mcp__user-tools__`.'
    expect(CODEX_TOOL_NAMING.fromClaude(text)).toBe(
      'Use mcp__bridge__Read, then mcp__bridge_more__project_session_read; never prefix others with `mcp__bridge*__`.',
    )
  })
})
