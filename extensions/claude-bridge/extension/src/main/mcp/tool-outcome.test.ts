import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
import { executeTool, setExternalMcpManager } from './executor'
import { getRegisteredTools, toolRegistry } from './tool-registry'
import { probeHostDeclaration, USER_MACHINE_TRAITS } from './host-declaration'

afterEach(() => { setExternalMcpManager(null); toolRegistry.delete('SyntheticFailure') })
it('advertises only executable capabilities and returns structured failures for every dispatch class', async () => {
  const stubs = ['Agent', 'TeamCreate', 'TeamDelete', 'SendMessage', 'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList', 'TaskOutput', 'TaskStop', 'Skill']
  const declaration = await probeHostDeclaration(getRegisteredTools(), USER_MACHINE_TRAITS, { which: async () => null })
  expect(declaration.tools.filter(name => stubs.includes(name))).toEqual([])
  toolRegistry.set('SyntheticFailure', async () => { throw new Error('synthetic built-in reason') })
  setExternalMcpManager({ hasExternalTool: name => name === 'external', callTool: async () => { throw new Error('synthetic external reason') },
    readCatalogResource: async () => { throw new Error('resource reason') }, getCatalogPrompt: async () => { throw new Error('prompt reason') } })
  for (const name of [...stubs, 'SyntheticFailure', 'external', '__bridge_mcp_resource_read', '__bridge_mcp_prompt_get']) {
    const result = await executeTool(name, { uri: 'synthetic', name: 'synthetic' })
    expect(result.isError, name).toBe(true)
    expect(result.content[0].text, name).toMatch(/Error|unsupported|Unknown/i)
  }
  for (const name of ['Bash', 'PowerShell', 'ExitWorktree', 'NotebookEdit', 'WebFetch', 'LspDiagnostics', 'PushNotification', 'ShowWidget', 'TodoWrite']) {
    const result = await executeTool(name, {})
    expect(result.isError, name).toBe(true)
    expect(result.content[0].text, name).toMatch(/Error:/)
  }
})
