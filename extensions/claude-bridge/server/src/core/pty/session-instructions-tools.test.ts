import { describe, expect, it } from 'vitest'
import { sessionInstructions } from './session-instructions'
import { engineDescriptor } from '../engine/engines'

describe('sessionInstructions tool naming hygiene across engines', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: never advertises ListAgents and prefixes project_session_subagents with the engine prefix',
    (engine) => {
      const prefix = engineDescriptor(engine).mcpToolPrefix
      const text = sessionInstructions({ cwd: '/project' }, engine)

      expect(text).not.toContain('ListAgents')
      expect(text).toContain(`${prefix}project_sessions_list`)
      expect(text).toContain(`${prefix}project_session_subagents(session_id)`)
      expect(text).toContain(`${prefix}project_session_read(session_id, agent_id, tail)`)
      expect(text).toContain(`never prefix native or undeclared agent tools with \`${prefix}\``)
    },
  )
})
