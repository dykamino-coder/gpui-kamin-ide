import { expect, it } from 'vitest'
import { MCP_TOOLS } from '../mcp-tools'

const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name)!

it('describes the same command timeout for both shells and durable tasks', () => {
  expect(tool('Bash').inputSchema).toEqual(tool('PowerShell').inputSchema)
  for (const name of ['Bash', 'PowerShell']) {
    const spec = tool(name)
    expect(spec.description).toContain('default 25 minutes, maximum 30 minutes')
    expect(JSON.stringify(spec)).not.toMatch(/24 hours/)
  }
  expect(tool('PowerShell').description).toContain('Windows PowerShell 5.1')
})

it('advertises implemented Read and WebFetch behavior without unsupported parameters', () => {
  expect(tool('Read').description).toContain('PDF rendering is not implemented')
  expect(tool('Read').description).toContain('bridge-upload://')
  expect(tool('Read').description).toContain('bridge-media://')
  expect(tool('Read').inputSchema.properties).not.toHaveProperty('pages')
  expect(tool('WebFetch').description).toContain('No separate model processes the prompt')
  expect(tool('WebFetch').description).toContain('private')
  expect(tool('Write').description).not.toContain('will fail if you did not read')
  expect(JSON.stringify(MCP_TOOLS)).not.toContain('dangerouslyDisableSandbox')
})

it('uses the same paths and integer ranges for both file clients', () => {
  const props = (name: string) => tool(name).inputSchema.properties
  for (const name of ['Read', 'Write', 'Edit'])
    expect(props(name)).toMatchObject({ file_path: { minLength: 1, description: expect.stringContaining('relative') } })
  expect(props('Read')).toMatchObject({
    limit: { type: 'integer', minimum: 1 },
    offset: { type: 'integer', minimum: 0 },
    byte_limit: { type: 'integer', minimum: 1, maximum: 262144 },
  })
  for (const key of ['head_limit', 'offset', '-A', '-B', '-C', 'context'])
    expect(props('Grep')).toMatchObject({ [key]: { type: 'integer', minimum: 0 } })
  expect(tool('Glob').description).toContain('50000')
  expect(tool('Grep').description).toContain('!**/node_modules/**')
})

it('requires a worktree path and makes discarding local files an explicit option', () => {
  expect(tool('ExitWorktree').inputSchema).toMatchObject({
    properties: { path: { type: 'string' }, force: { type: 'boolean' } },
    required: ['path'],
  })
  expect(tool('ExitWorktree').description).toContain('ignored files by default')
})

it('documents zero-based LSP input and one-based text results', () => {
  for (const name of ['LspHover', 'LspDefinition', 'LspReferences']) {
    expect(tool(name).inputSchema).toMatchObject({
      properties: {
        line: { type: 'integer', minimum: 0 },
        character: { type: 'integer', minimum: 0 },
      },
      required: ['file', 'line'],
    })
  }
  for (const name of ['LspDiagnostics', 'LspHover', 'LspDefinition', 'LspReferences']) {
    expect(tool(name).description).toContain('one-based')
    expect(tool(name).description).not.toContain('JSON array')
  }
})

it('offers the same optional session-relative path format on both file lists', () => {
  for (const name of ['Grep', 'Glob']) {
    const { properties, required } = tool(name).inputSchema
    expect(properties).toMatchObject({ relative_paths: { type: 'boolean' } })
    expect(required).not.toContain('relative_paths')
  }
  expect(tool('Read').description).toContain('relative to the session working directory')
})

it('describes widgets as optional declarative visuals using actual theme tokens', () => {
  const widget = JSON.stringify(tool('ShowWidget'))
  expect(widget).not.toMatch(/freely|dark|inline js/i)
  for (const token of [
    '--text-primary',
    '--text-secondary',
    '--bg-surface',
    '--bg-overlay',
    '--accent-primary',
    '--accent-action',
  ])
    expect(widget).toContain(token)
  expect(widget).toContain('Script elements do not execute')
})
