import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
import { executeTool, setExternalMcpManager } from './executor'
import { getRegisteredTools, toolRegistry } from './tool-registry'
import { probeHostDeclaration, USER_MACHINE_TRAITS } from '@kamin/bridge-host/main/mcp/host-declaration'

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

it('rejects unavailable client tools even when arguments claim availability', async () => {
  const name = 'preview_mount'
  const original = toolRegistry.get(name)!
  const handler = vi.fn(async () => ({ content: [] }))
  toolRegistry.set(name, handler)
  try {
    for (const availableTools of [[], ['Read']]) {
      const result = await executeTool(name, { availableTools: [name] }, { availableTools })
      expect(result.isError).toBe(true)
      expect(result.content[0]?.text).toContain('preview_mount is not available')
    }
    expect(handler).not.toHaveBeenCalled()
    await executeTool(name, {}, { availableTools: [name] })
    await executeTool(name, {})
    expect(handler).toHaveBeenCalledTimes(2)
  } finally {
    toolRegistry.set(name, original)
  }
})
