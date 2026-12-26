import { expect, it } from 'vitest'
import { CLIENT_TOOLS } from '@kamin/bridge-contracts/client-tools'
import { INTERACTIVE_TOOLS } from './interactive-tools'
import { mcpCallTimeoutMs } from './session-mcp-call'

const deadlines = [
  [null, ['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode']],
  [
    30 * 60_000,
    [
      'Read',
      'Write',
      'Edit',
      'Glob',
      'Grep',
      'Bash',
      'PowerShell',
      'NotebookEdit',
      'WebFetch',
      'EnterWorktree',
      'ExitWorktree',
      'LspDiagnostics',
      'LspHover',
      'LspDefinition',
      'LspReferences',
      'BridgeExtensions',
      'ManageBridgeExtension',
    ],
  ],
  [
    120_000,
    [
      'ListWorkspaceSkills',
      'BashOutput',
      'KillShell',
      'PushNotification',
      'ShowWidget',
      'preview_mount',
      'preview_update',
      'preview_unmount',
      'TodoWrite',
      'TodoList',
      'ToolSearch',
    ],
  ],
] as const

it('covers the entire client catalog and keeps Codex interactive routing in sync', () => {
  expect(deadlines.flatMap(([, names]) => [...names]).sort()).toEqual(Object.keys(CLIENT_TOOLS).sort())
  expect([...INTERACTIVE_TOOLS]).toEqual(deadlines[0][1])
})

it('keeps built-in deadlines independent of the external server catalog', () => {
  for (const [ms, names] of deadlines) {
    for (const name of names) {
      expect(mcpCallTimeoutMs({ registeredTools: [] }, name), name).toBe(ms)
      const registeredTools = [{ name, description: '', inputSchema: {} }]
      expect(mcpCallTimeoutMs({ registeredTools }, name), name).toBe(ms)
    }
  }
})

it('keeps older clients and unknown tool names bounded', () => {
  for (const name of ['WebSearch', 'Monitor']) expect(mcpCallTimeoutMs({ registeredTools: [] }, name)).toBe(30 * 60_000)
  for (const name of ['constructor', '__proto__', 'custom'])
    expect(mcpCallTimeoutMs({ registeredTools: [] }, name)).toBe(120_000)
})
