import { describe, expect, it } from 'vitest'
import { AGENT_ENGINES, engineDescriptor } from '../engine/engines'
import { bridgeClaudeMd } from './bridge-default-claude-md'
import { CODEX_RUNTIME_TEXT } from './runtime-settings-context'

describe('standing rules name the tools each engine really has', () => {
  // The native AskUserQuestion is disabled in every engine. A bare name sent
  // Claude's first question to it ("No such tool available") before the gateway's.
  it.each(AGENT_ENGINES)('%s asks the user only through the gateway question tool', (engine) => {
    const runtime = engineDescriptor(engine).runtimeText
    expect(runtime.ask).toMatch(/^`mcp_[\w-]*_AskUserQuestion`$/)
    const text = bridgeClaudeMd(undefined, runtime)
    expect(text).toContain(runtime.ask)
    expect(text).not.toMatch(/(?<![\w-])AskUserQuestion/)
  })

  it('steers Codex to look tools up by exact name, not by description words', () => {
    const instructions = CODEX_RUNTIME_TEXT.discovery((tool) => tool === 'Read')
    expect(instructions).toContain('mcp__user-tools__Read({file_path})')
    expect(instructions).not.toContain('mcp__user-tools__Grep')
    expect(instructions).toContain('Match exact names, never description words')
    expect(instructions).toContain('ALL_TOOLS.map(t => t.name)')
    expect(instructions).toContain('get_commit')
    expect(instructions).toContain('Verify the provider')
    expect(instructions).toContain('tool_search for deferred tools')
  })
})
