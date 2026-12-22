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
    expect(CODEX_RUNTIME_TEXT.discovery).toContain('t.name === "mcp__bridge__Read"')
    expect(CODEX_RUNTIME_TEXT.discovery).toContain('ALL_TOOLS.map(t => t.name)')
    expect(CODEX_RUNTIME_TEXT.discovery).toContain('get_commit')
    expect(CODEX_RUNTIME_TEXT.discovery).toContain('never filter by description words')
  })
})
