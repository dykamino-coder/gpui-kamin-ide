import { expect, it, vi } from 'vitest'
import { executeTool } from '../executor'

vi.mock('vscode', () => ({}))

function session() {
  const context = { tabId: 'reused-tab', todos: {} }
  return {
    write: (todos: unknown) => executeTool('TodoWrite', { todos }, context),
    read: async () => (await executeTool('TodoList', {}, context)).content[0]?.text,
  }
}

it('isolates sessions sharing a tab ID and stores a snapshot of the declared fields only', async () => {
  const first = session()
  const second = session()
  const item = { content: 'Read', status: 'in_progress', activeForm: 'Reading' }
  const input = [{ ...item, extra: 'not in the schema' }]
  expect((await first.write(input)).isError).toBeUndefined()
  input[0]!.content = 'changed after the call'
  expect(await second.read()).toBe('No todos.')
  expect(JSON.parse((await first.read())!)).toEqual([item])
  await first.write([])
  expect(await first.read()).toBe('No todos.')
})

it('preserves stable IDs and rejects ambiguous replacements atomically', async () => {
  const chat = session()
  const item = { taskId: 'build.1', content: 'Verify', status: 'pending' }
  await chat.write([item])
  for (const taskId of [item.taskId, '', null, 1, 'a b', 'x'.repeat(129)]) {
    expect((await chat.write([item, { ...item, taskId }])).isError).toBe(true)
    expect(JSON.parse((await chat.read())!)).toEqual([item])
  }
})

it('validates the whole list before committing and keeps the last valid list on failure', async () => {
  const chat = session()
  const item = { content: 'test', status: 'pending' }
  await chat.write([item])
  for (const bad of [null, 1, {}, { ...item, content: 12 }, { ...item, status: 'done' }, { ...item, activeForm: false }]) {
    expect((await chat.write([item, bad])).isError).toBe(true)
    expect(JSON.parse((await chat.read())!)).toEqual([item])
  }
})

it('cannot create an implicit process-wide list when no session owns the call', async () => {
  expect((await executeTool('TodoWrite', { todos: [] })).isError).toBe(true)
  expect((await executeTool('TodoList', {})).isError).toBe(true)
})

it.each(['write', 'switch'])('recovers confirmed replacements until a live %s', async action => {
  const { ConnectionManager } = await import('../../ws/kaminide-tab')
  const manager = new ConnectionManager(
    { serverUrl: 'ws://synthetic', token: 'synthetic' } as import('@kamin/bridge-host/shared/types').ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as import('@kaminide/host-compat').BrowserWindow, 'tab', 'saved',
  )
  const internal = manager as any
  internal.announceExecutor = vi.fn()
  const list = async () => (await executeTool('TodoList', {}, internal.mcpCallCtx())).content[0]?.text
  const rows = (id: string, pos: number, is_error = false) => [
    { _pos: pos, type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__user-tools__TodoWrite',
      input: { todos: [{ taskId: 'step-' + id, content: id, status: 'completed' }] } }] } },
    { _pos: pos + 1, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error }] } },
  ]
  try {
    internal.setState({ status: 'authenticated', sessionId: 'one' })
    expect(await list()).toBe('No todos.')
    const [pending, result] = rows('newest', 50)
    internal.dispatchMessage({ type: 'jsonl:entries', replay: true, entries: [
      ...rows('failed', 40, true), pending, ...rows('saved', 20), ...rows('older', 10),
    ] })
    expect(JSON.parse((await list())!)).toEqual([{ taskId: 'step-saved', content: 'saved', status: 'completed' }])
    internal.dispatchMessage({ type: 'jsonl:entries', replay: true, entries: [result] })
    expect(await list()).toContain('newest')
    if (action === 'switch') {
      const previous = internal.mcpCallCtx()
      internal.dispatchMessage({ type: 'jsonl:entries', replay: true, entries: rows('unread', 60) })
      internal.setState({ status: 'authenticated', sessionId: 'two' })
      internal.dispatchMessage({ type: 'jsonl:entries', replay: true, entries: rows('other', 70) })
      expect((await executeTool('TodoList', {}, previous)).content[0]?.text).toBe('No todos.')
      expect(await list()).toBe('No todos.')
      return
    }
    await executeTool('TodoWrite', { todos: [] }, internal.mcpCallCtx())
    expect(await list()).toBe('No todos.')
    internal.setState({ status: 'authenticated', sessionId: 'two' })
    expect(await list()).toBe('No todos.')
  } finally {
    manager.dispose()
  }
})

it('retains todos across transport loss and drops them when the owning session ends or changes', async () => {
  const { ConnectionManager } = await import('../../ws/kaminide-tab')
  const manager = new ConnectionManager(
    { serverUrl: 'ws://synthetic', token: 'synthetic' } as import('@kamin/bridge-host/shared/types').ConnectionConfig,
    { webContents: { send: vi.fn() } } as unknown as import('@kaminide/host-compat').BrowserWindow, 'one-tab',
  )
  const internal = manager as any
  internal.announceExecutor = vi.fn()
  const attach = (sessionId: string) => internal.setState({ status: 'authenticated', sessionId })
  const list = async () => (await executeTool('TodoList', {}, internal.mcpCallCtx())).content[0]?.text
  try {
    attach('first')
    const owner = internal.mcpCallCtx()
    await executeTool('TodoWrite', { todos: [{ content: 'test', status: 'pending' }] }, owner)
    manager.disconnect()
    attach('first')
    expect(await list()).toContain('test')
    attach('second')
    expect(await list()).toBe('No todos.')
    await executeTool('TodoWrite', { todos: [{ content: 'late', status: 'completed' }] }, owner)
    expect(await list()).toBe('No todos.')
    await executeTool('TodoWrite', { todos: [{ content: 'new', status: 'pending' }] }, internal.mcpCallCtx())
    manager.disconnect({ endSession: true })
    expect(await list()).toBe('No todos.')
  } finally {
    manager.dispose()
  }
})
