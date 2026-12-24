import { describe, expect, it, vi } from 'vitest'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))

const changes = (frames: Array<Record<string, unknown>>) =>
  frames.filter(f => f.type === 'session:change-effort').map(f => f.effort)

describe.each(['claude', 'codex', 'antigravity'] as const)('%s effort on reconnect', engine => {
  const ready = { type: 'session:created', engine, sessionId: 'current', effort: 'low' }

  it('carries only the latest choice in resume and avoids a restart if already applied', async () => {
    const { m, internal, frames, socket } = manager({ engine, effort: 'low' })
    m.changeEffort('high')
    m.changeEffort('medium')
    internal.session.link.adopt(socket)
    await internal.session.start.begin(socket)
    expect(frames.find(f => f.type === 'session:resume')?.effort).toBe('medium')
    internal.session.dispatchMessage({ ...ready, effort: 'medium' })
    internal.session.dispatchMessage(ready)
    expect(changes(frames)).toEqual([])
  })

  it('sends the last choice before queued input at the server startup gate', () => {
    const { m, internal, frames, socket } = manager({ engine })
    internal.session.link.adopt(socket)
    m.changeEffort('medium')
    m.changeEffort('high')
    m.submitText('test', 'queued')
    expect(changes(frames)).toEqual([])
    internal.session.dispatchMessage({ ...ready, cliPending: true })
    expect(frames.map(f => f.type).filter(t => t === 'session:submitText' || t === 'session:change-effort'))
      .toEqual(['session:change-effort', 'session:submitText'])
    internal.session.dispatchMessage({ ...ready, type: 'session:started' })
    internal.session.dispatchMessage(ready)
    expect(changes(frames)).toEqual(['high'])
    m.changeEffort('low')
    expect(changes(frames)).toEqual(['high', 'low'])
  })

  it('applies the level at fresh launch without changing another tab', async () => {
    const a = manager({ engine, effort: 'low' })
    const b = manager({ engine, effort: 'medium' })
    a.internal.session.identity.conversationId = b.internal.session.identity.conversationId = null
    a.m.changeEffort('high')
    for (const tab of [b, a]) {
      tab.internal.session.link.adopt(tab.socket)
      await tab.internal.session.start.begin(tab.socket)
    }
    expect(a.frames.find(f => f.type === 'session:create')?.effort).toBe('high')
    expect(b.frames.find(f => f.type === 'session:create')?.effort).toBe('medium')
  })

  it('does not forward an offline selection to a replacement conversation', () => {
    const { m, internal, frames, socket } = manager({ engine })
    m.changeEffort('high')
    internal.session.core.adopt('00000000-0000-4000-8000-000000000002')
    internal.session.link.adopt(socket)
    internal.session.dispatchMessage(ready)
    expect(changes(frames)).toEqual([])
  })

  it('keeps a failed socket write until the next authenticated session', () => {
    const { m, internal, socket, frames } = manager({ engine })
    internal.session.link.adopt(socket)
    internal.session.dispatchMessage(ready)
    internal.session.link.adopt({ ...socket, send() { throw new Error('socket closed') } })
    m.changeEffort('high')
    internal.session.link.adopt(socket)
    internal.session.dispatchMessage(ready)
    expect(changes(frames)).toEqual(['high'])
  })

  it('does not carry a stored or pending level into a different engine', async () => {
    const { m, internal, socket, frames } = manager({ engine, effort: 'high' })
    m.changeEffort('medium')
    internal.session.link.adopt(socket)
    internal.session.dispatchMessage({ ...ready, engine: engine === 'claude' ? 'antigravity' : 'claude', effort: undefined })
    await internal.session.start.begin(socket)
    expect(changes(frames)).toEqual([])
    expect(frames.find(f => f.type === 'session:resume')).not.toHaveProperty('effort')
  })
})
