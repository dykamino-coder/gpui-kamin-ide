import { expect, it, vi } from 'vitest'
import { executeTool } from '../executor'

vi.mock('vscode', () => ({}))

it('searches only registered tools supported on this client, including an empty declaration', async () => {
  const context = { availableTools: ['Read', 'Grep', 'unregistered'] }
  const search = async (query: string) => (await executeTool('ToolSearch', {
    query, availableTools: ['PowerShell'],
  }, context)).content[0].text
  expect(await search('')).toBe('Available tools (2):\nRead, Grep')
  expect(await search('  RE ')).toContain('Read\nGrep')
  expect(await search('shell')).toBe('No tools found matching "shell". Available tools: Read, Grep')
  const empty = await executeTool('ToolSearch', {}, { availableTools: [] })
  expect(empty.content[0].text).toContain('Available tools (0)')
})

it('keeps legacy lookup with no declaration and validates search input', async () => {
  const result = await executeTool('ToolSearch', { query: 'lsp', max_results: 1 })
  expect(result.content[0].text).toBe('Tools matching "lsp" (1):\nLspDiagnostics')
  for (const max_results of [0, -1, 1.5, '3', null]) {
    expect((await executeTool('ToolSearch', { query: 'lsp', max_results })).isError).toBe(true)
  }
  expect((await executeTool('ToolSearch', { query: 2 })).content[0].text).toContain('query must be a string')
})
