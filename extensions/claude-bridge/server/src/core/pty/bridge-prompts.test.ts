// Claude's built-in prompt commands (/init, /security-review, …) run on every
// engine: Claude's CLI has them; ChatGPT and Antigravity get Bridge's own
// instructions through the engine's declared command table.
import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { submitTextToSession } from './session-io'
import { componentInvocation } from './user-components'
import { bridgePromptNames } from './bridge-prompts'
import { withoutContextBlocks } from '../engine/context-block'
import { engineDescriptor } from '../engine/engines'
import {
  BRIDGE_PROMPT_COMMANDS,
  withBridgePrompts,
  type ChatCommandEntry,
} from '@kamin/bridge-contracts/bridge-prompt-commands'
import type { PtySession } from '../types/pty'

type Engine = 'claude' | 'codex' | 'antigravity'
function session(engine: Engine): PtySession {
  return {
    id: `prompts-${engine}`,
    state: 'running',
    engine,
    cwd: '/project',
    ws: { readyState: 3 },
    agentInput: { submit: vi.fn() },
    mcpCallCount: 0,
    inputCount: 0,
    lastActivityAt: new Date(),
  } as unknown as PtySession
}
const declared = (engine: Engine) => engineDescriptor(engine).chat.slashCommands as readonly ChatCommandEntry[]

describe('prompt commands on every engine', () => {
  it('every prompt command has Bridge instructions, and every text is declared', () => {
    expect(BRIDGE_PROMPT_COMMANDS.map((entry) => entry.name.slice(1)).sort()).toEqual(bridgePromptNames().sort())
  })

  it.each(['codex', 'antigravity'] as const)('%s declares every prompt command it does not run itself', (engine) => {
    for (const prompt of BRIDGE_PROMPT_COMMANDS) {
      const entry = declared(engine).find((command) => command.name === prompt.name)
      expect(entry, prompt.name).toBeDefined()
    }
  })

  it.each(['codex', 'antigravity'] as const)(
    '%s: /init sends Bridge instructions as hidden context and keeps the typed line',
    (engine) => {
      const active = session(engine)
      const typed = '/init focus on the server'
      submitTextToSession(active, typed, `init-${engine}`)
      const [input, , original] = vi.mocked(active.agentInput!.submit).mock.calls.at(-1)!
      expect(input).toContain('write an AGENTS.md')
      expect(input).toContain('Additional instructions from the user: focus on the server')
      expect(input).not.toMatch(/^\s*\//)
      expect(withoutContextBlocks(input)).toBe(typed)
      expect(original).toBe(typed)
    },
  )

  it('claude: its CLI runs its own /init; Bridge sends the line as typed', () => {
    const active = session('claude')
    expect(componentInvocation(active, '/init')).toBeUndefined()
    submitTextToSession(active, '/init')
    expect(vi.mocked(active.agentInput!.submit).mock.calls.at(-1)![0]).toBe('/init')
  })

  it("an engine's own command of the same name wins over Bridge's prompt", () => {
    const own = [{ name: '/review', description: 'engine review' }]
    const table = withBridgePrompts(own)
    expect(table.filter((entry) => entry.name === '/review')).toEqual(own)
    expect(table.find((entry) => entry.name === '/init')?.prompt).toBe(true)
  })
})
