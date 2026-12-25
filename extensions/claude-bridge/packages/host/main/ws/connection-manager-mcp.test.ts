import { afterEach, describe, expect, it, vi } from 'vitest'
const execute = vi.hoisted(() => vi.fn())
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: execute }))
import { ConnectionManager } from './kaminide-tab'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'

const managers: ConnectionManager[] = []
afterEach(() => { for (const manager of managers.splice(0)) manager.disconnect({ endSession: true }); vi.clearAllMocks() })
function manager(tab: string) {
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { webContents: { send: publish } } as unknown as BrowserWindow, tab)
  managers.push(manager)
  const frames: string[] = []
  const policies: unknown[] = []
  const commands: any[] = []
  const socket = { readyState: 1, bufferedAmount: 0, send: (frame: string) => {
    const message = JSON.parse(frame)
    if (message.type === 'session:workspace-permission') policies.push(message)
    else if (message.type === 'commands:report') commands.push(message.report)
    else frames.push(frame)
  }, removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
  const internal = manager as any
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage({ type: 'session:created', sessionId: tab })
  expect(policies).toEqual([{ type: 'session:workspace-permission', sessionId: tab, mode: 'bypassPermissions' }])
  return { manager, internal, frames, socket, publish, commands }
}

describe('legacy renderer results', () => {
  function waiting() {
    const m = manager('chat')
    m.manager.setPermissionMode('ask')
    m.internal.session.tools.rules = { getToolCategory: () => 'shell', checkPermission: () => 'ask' }
    m.internal.session.dispatchMessage({ type: 'mcp:call', requestId: 'r', toolName: 'Write', input: { file_path: 'file.txt' } })
    expect(m.manager.hasPendingPermission('r')).toBe(true)
    return m
  }

  it.each(['response', 'denied'])('retires the question once before acknowledging a %s', async type => {
    const m = waiting()
    if (type === 'response') m.manager.respondMcp('r', { content: [] })
    else m.manager.denyMcp('r', 'declined')
    expect(m.manager.hasPendingPermission('r')).toBe(false)
    m.manager.respondMcp('r', 'late')
    m.manager.denyMcp('r', 'late')
    m.manager.respondPermission('r', 'allow_once')
    expect(m.frames).toHaveLength(1)
    expect(JSON.parse(m.frames[0]!).type).toBe('mcp:' + type)
    expect(m.manager.hasPendingMcp('r')).toBe(true)
    m.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 'chat', requestId: 'r', accepted: true })
    await vi.waitFor(() => expect(m.manager.hasPendingMcp('r')).toBe(false))
    expect(execute).not.toHaveBeenCalled()
    expect(m.publish.mock.calls.find(call => call[2]?.status === (type === 'response' ? 'completed' : 'denied'))?.[2])
      .toMatchObject({ toolName: 'Write', input: { file_path: 'file.txt' } })
    expect(m.publish.mock.calls.filter(([name]) => name === 'permission-resolved')).toHaveLength(1)
  })

  it('reports an acknowledged client error as failed', async () => {
    const m = waiting()
    m.manager.respondMcp('r', { isError: true, content: [] })
    m.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 'chat', requestId: 'r', accepted: true })
    await vi.waitFor(() => expect(m.manager.hasPendingMcp('r')).toBe(false))
    expect(m.publish.mock.calls.filter(([name]) => name === 'mcp-activity').map(call => call[2].status))
      .toEqual(['pending', 'failed'])
  })

  it('rejects an unknown permission decision without executing', async () => {
    const m = waiting()
    m.manager.respondPermission('r', 'unknown' as never)
    await vi.waitFor(() => expect(m.frames).toHaveLength(1))
    expect(JSON.parse(m.frames[0]!)).toMatchObject({ type: 'mcp:denied', reason: 'Invalid permission decision' })
    m.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 'chat', requestId: 'r', accepted: true })
    await vi.waitFor(() => expect(m.manager.hasPendingMcp('r')).toBe(false))
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not settle a durable task from the renderer', () => {
    const m = waiting()
    m.internal.session.tools.mcp.calls.get('r').executorId = 'durable'
    m.manager.respondMcp('r', 'late')
    m.manager.denyMcp('r', 'late')
    expect(m.frames).toHaveLength(0)
    expect(m.manager.hasPendingPermission('r')).toBe(true)
    delete m.internal.session.tools.mcp.calls.get('r').executorId
  })

  it('keeps ownership with the executor from approval through acknowledgement', async () => {
    let finish!: (result: unknown) => void
    execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const m = waiting()
    m.manager.respondPermission('r', 'allow_once')
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    m.manager.respondMcp('r', 'late')
    m.manager.denyMcp('r', 'late')
    expect(m.frames).toHaveLength(0)
    finish({ content: [{ type: 'text', text: 'real' }] })
    await vi.waitFor(() => expect(m.frames).toHaveLength(1))
    expect(JSON.parse(m.frames[0]!).result.content[0].text).toBe('real')
    m.manager.denyMcp('r', 'late')
    m.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 'chat', requestId: 'r', accepted: true })
    await vi.waitFor(() => expect(m.manager.hasPendingMcp('r')).toBe(false))
    expect(m.frames).toHaveLength(1)
  })
})

describe('INC-2026-0057 manager lifecycle', () => {
  it.each(['response', 'denied'] as const)('delivers cold resume Read %s before session binding exactly once', async (kind) => {
    const m = manager('cold-resume')
    m.internal.session.tools.mcp.sessionId = null
    m.internal.session.tools.mcp.calls.set('cold', { toolName: 'Read', input: { file_path: '/image.png' }, preparation: true })
    const outcome = kind === 'response'
      ? { type: 'mcp:response', requestId: 'cold', result: { content: [{ type: 'image', data: 'cGl4ZWxz', mimeType: 'image/png' }] } }
      : { type: 'mcp:denied', requestId: 'cold', reason: 'permission denied' }
    await expect(m.internal.session.tools.mcp.queue(outcome)).resolves.toEqual(outcome)
    expect(m.frames.map(frame => JSON.parse(frame))).toEqual([outcome])
    expect(m.internal.session.tools.mcp.sessionId).toBeNull()
  })

  it('only terminal disposal aborts execution, without ending the server session', async () => {
    execute.mockImplementation((_name, _input, context) => new Promise(resolve => {
      context.signal.addEventListener('abort', () => resolve('cancelled'), { once: true })
    }))
    const m = manager('terminal')
    m.internal.session.dispatchMessage({ type: 'mcp:call', requestId: 'r', toolName: 'Bash', input: {} })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    const signal = execute.mock.calls[0]![2].signal as AbortSignal
    m.manager.disconnect()
    expect(signal.aborted).toBe(false)
    expect(m.manager.hasPendingMcp('r')).toBe(true)
    m.internal.session.link.adopt(m.socket)
    m.manager.dispose()
    m.manager.dispose()
    expect(signal.aborted).toBe(true)
    expect(m.manager.hasPendingMcp('r')).toBe(false)
    expect(m.frames).toHaveLength(0) // retain the CLI for reattach, no session:end
    m.manager.connect()
    m.internal.session.dispatchMessage({ type: 'mcp:call', requestId: 'late', toolName: 'Bash', input: {} })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).toHaveBeenCalledOnce()
  })

  it('retains execution across reconnect and completes only after the owning ack', async () => {
    let finish!: (result: unknown) => void
    execute.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const m = manager('s')
    m.internal.session.dispatchMessage({ type: 'mcp:call', requestId: 'r', toolName: 'Write', input: {} })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    m.manager.disconnect()
    finish('synthetic result')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(m.manager.hasPendingMcp('r')).toBe(true)
    expect(m.frames).toHaveLength(0)
    m.internal.session.link.adopt(m.socket)
    m.internal.session.dispatchMessage({ type: 'session:created', sessionId: 's' })
    expect(m.frames).toHaveLength(1)
    expect(m.commands.at(-1).calls).toEqual([{ id: 'r', output: '' }])
    m.internal.session.dispatchMessage({ type: 'mcp:call', requestId: 'r', toolName: 'Write', input: {} })
    expect(execute).toHaveBeenCalledOnce()
    m.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 'other', requestId: 'r', accepted: true })
    expect(m.manager.hasPendingMcp('r')).toBe(true)
    m.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 's', requestId: 'r', accepted: true })
    await vi.waitFor(() => expect(m.manager.hasPendingMcp('r')).toBe(false))
    m.internal.session.dispatchMessage({ type: 'mcp:call', requestId: 'r', toolName: 'Write', input: {} })
    expect(m.commands.at(-1)).toEqual({ calls: [], shells: [], instance: expect.any(String) })
    expect(execute).toHaveBeenCalledOnce()
    expect(m.publish.mock.calls.filter(call => call[2]?.status === 'completed')).toHaveLength(1)
  })

  it('routes denial to one owning tab and rejects server-session replacement', async () => {
    const a = manager('a')
    const b = manager('b')
    a.internal.session.tools.mcp.calls.set('r', { toolName: 'Write', input: {} })
    b.manager.denyMcp('r', 'synthetic denial')
    expect(b.frames).toHaveLength(0)
    a.manager.denyMcp('r', 'synthetic denial')
    expect(JSON.parse(a.frames[0]!)).toMatchObject({ type: 'mcp:denied', sessionId: 'a' })
    a.internal.session.dispatchMessage({ type: 'session:created', sessionId: 'replacement' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(a.manager.hasPendingMcp('r')).toBe(false)
    expect(a.publish.mock.calls.some(call => call[2]?.status === 'completed')).toBe(false)
  })
})


describe('INC-2026-0080 delivery budget', () => {
  it('waits for enough socket capacity for the whole frame', async () => {
    execute.mockResolvedValue('x'.repeat(2 * 1024 * 1024))
    const m = manager('s')
    m.socket.bufferedAmount = 3 * 1024 * 1024
    m.internal.session.dispatchMessage({ type: 'mcp:call', requestId: 'r', toolName: 'Read', input: {} })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(m.frames).toHaveLength(0)
    m.socket.bufferedAmount = 0
    m.internal.session.tools.results.attach('s')
    expect(m.frames).toHaveLength(1)
    m.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 's', requestId: 'r', accepted: true })
    await vi.waitFor(() => expect(m.manager.hasPendingMcp('r')).toBe(false))
  })

  it('publishes the bounded error actually acknowledged by the server', async () => {
    execute.mockResolvedValue({ content: [{ type: 'image', data: 'x'.repeat(5 * 1024 * 1024), mimeType: 'image/png' }] })
    const m = manager('s')
    m.internal.session.dispatchMessage({ type: 'mcp:call', requestId: 'r', toolName: 'Read', input: {} })
    await vi.waitFor(() => expect(m.frames).toHaveLength(1))
    const frame = JSON.parse(m.frames[0]!)
    expect(frame.result.isError).toBe(true)
    m.internal.session.dispatchMessage({ type: 'mcp:result-ack', sessionId: 's', requestId: 'r', accepted: true })
    await vi.waitFor(() => expect(m.manager.hasPendingMcp('r')).toBe(false))
    expect(m.publish.mock.calls.find(call => call[2]?.status === 'failed')?.[2].result).toEqual(frame.result)
  })
})
