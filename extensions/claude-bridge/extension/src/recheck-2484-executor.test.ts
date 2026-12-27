import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { handleMcpCall } from '@kamin/bridge-client/host/mcp-pipeline'
import { executeTool } from '@kamin/bridge-host/main/mcp/executor'
vi.mock('@kamin/bridge-host/main/mcp/tool-registry', async () => {
  const { readFile, writeFile, editFile } = await import('@kamin/bridge-host/main/mcp/tools/file-system')
  const { notebookEdit } = await import('@kamin/bridge-host/main/mcp/tools/notebook')
  return {
    toolRegistry: new Map<string, unknown>([
      ['Read', readFile],
      ['Write', writeFile],
      ['Edit', editFile],
      ['NotebookEdit', notebookEdit],
    ]),
  }
})
let dir: string
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})
async function target(name: string) {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grant-'))
  return path.join(dir, name)
}
it.each(['probe', 'ordinary', 'stale'])('%s Read through the built-in executor', async (mode) => {
  const file_path = await target(mode + '-SKILL.md')
  await fs.writeFile(file_path, 'v2')
  const replies: any[] = []
  const ctx: any = {
    tabId: 't',
    conversationId: 'chat',
    commandOwner: () => 'task-owner',
    window: { webContents: { send: vi.fn() } },
    pendingMcpCalls: new Map(),
    pendingPermissions: new Map(),
    permissionMode: () => 'bypassPermissions',
    permissionManager: {},
    tools: {
      diagnostic: vi.fn(),
      catalogRelay: () => false,
      denyRule: () => undefined,
      unavailable: () => undefined,
      executor: async () => executeTool,
    },
    deliverResult: async (o: any) => {
      replies.push(o.result)
      return o
    },
    reportDeliveryFailure: vi.fn(),
  }
  await handleMcpCall(ctx, {
    requestId: 'r',
    toolName: 'Read',
    input: { file_path },
    authorizeComponent: mode === 'probe',
  })
  if (mode !== 'probe') expect(replies[0].content[0].text).toContain('v2')
  if (mode === 'stale') await fs.writeFile(file_path, 'v3')
  await handleMcpCall(ctx, { requestId: 'w', toolName: 'Write', input: { file_path, content: 'replace' } })
  expect(await fs.readFile(file_path, 'utf8')).toBe(mode === 'ordinary' ? 'replace' : mode === 'probe' ? 'v2' : 'v3')
  expect(!!replies[1].isError).toBe(mode !== 'ordinary')
})
const notebook = JSON.stringify({
  cells: [{ id: 'a', cell_type: 'markdown', source: ['before'], metadata: {} }],
  nbformat: 4,
  nbformat_minor: 5,
})
const me = { fileOwner: 'known' }
it.each(['cold', 'cached', 'empty', 'stream', 'notebook', 'create', 'edit', 'notebookEdit', 'overwrite'])(
  'requires a reader for %s',
  async (mode) => {
    const file_path = await target(mode.startsWith('notebook') ? 'a.ipynb' : 'a.txt')
    const content =
      mode === 'empty'
        ? ''
        : mode.startsWith('notebook')
          ? notebook
          : mode === 'stream'
            ? 'before\n' + 'x'.repeat(2300000)
            : 'before'
    const input = { file_path, limit: 1 }
    const write = { file_path, content: 'replace' }
    if (mode !== 'create') await fs.writeFile(file_path, content)
    if (mode === 'cached') await executeTool('Read', input, { fileOwner: 'other' })
    const read = await executeTool(
      mode === 'create' ? 'Write' : 'Read',
      mode === 'create' ? { file_path, content } : input,
    )
    expect(read.isError).toBeFalsy()
    if (mode === 'edit')
      expect((await executeTool('Edit', { file_path, old_string: 'before', new_string: 'after' })).isError).toBeFalsy()
    const edit = { notebook_path: file_path, cell_id: 'a', new_source: 'after' }
    if (mode === 'notebookEdit') expect((await executeTool('NotebookEdit', edit)).isError).toBe(true)
    expect((await executeTool('Write', write)).isError).toBe(true)
    const { writeFile } = await import('@kamin/bridge-host/main/mcp/tools/file-system')
    expect((await writeFile(write)).isError).toBe(true)
    expect((await executeTool('Read', input, me)).isError).toBeFalsy()
    if (mode === 'notebookEdit') expect((await executeTool('NotebookEdit', edit, me)).isError).toBeFalsy()
    if (mode === 'edit')
      expect(
        (await executeTool('Edit', { file_path, old_string: 'after', new_string: 'read' }, me)).isError,
      ).toBeFalsy()
    expect((await executeTool('Write', write, me)).isError).toBeFalsy()
    expect((await executeTool('Write', { file_path, content: 'final' }, me)).isError).toBeFalsy()
  },
)

it.each([true, false])('Edit creation grants overwrite only with a reader (known=%s)', async (known) => {
  const file_path = await target('created.txt')
  const caller = known ? me : undefined
  const input = { file_path, old_string: '', new_string: 'created' }
  expect((await executeTool('Edit', input, caller)).isError).toBeFalsy()
  const result = await executeTool('Write', { file_path, content: 'replaced' }, caller)
  expect(!!result.isError).toBe(!known)
  expect(await fs.readFile(file_path, 'utf8')).toBe(known ? 'replaced' : 'created')
})
