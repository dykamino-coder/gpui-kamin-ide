// F20: a frame from the server that cannot be read, or whose handling throws,
// is reported by its channel and size (never its content) and the session is
// restored from the server instead of carrying on without the event. The frame
// rules themselves: packages/client/test/frames.test.ts.
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'

const managers: ConnectionManager[] = []
afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
  vi.restoreAllMocks()
})

function manager() {
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow, 'tab')
  managers.push(m)
  const internal = m as any
  const socket = { readyState: 1, bufferedAmount: 0, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn() }
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live' })
  return { m, internal, socket }
}

it('a lost event closes the socket so the reattach restores the session, and is logged without content', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { internal, socket } = manager()
  internal.session.link.lastHeartbeatAt = 0
  vi.spyOn(internal.session, 'dispatchMessage').mockImplementation(() => { throw new Error('handler bug') })
  internal.session.link.receive(Buffer.from('{"type":"jsonl:status","secret":"token-abc"}'))
  expect(internal.session.link.lastHeartbeatAt, 'a valid frame still proves the socket alive').toBeGreaterThan(0)
  expect(socket.close).toHaveBeenCalledWith(1011, expect.stringContaining('jsonl:status'))
  expect(String(error.mock.calls[0])).toContain('jsonl:status')
  expect(String(error.mock.calls)).not.toContain('token-abc')
})

it('an unreadable frame is not proof of life and also restores the session', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { internal, socket } = manager()
  internal.session.link.lastHeartbeatAt = 0
  internal.session.link.receive(Buffer.from('{not json'))
  expect(internal.session.link.lastHeartbeatAt).toBe(0)
  expect(socket.close).toHaveBeenCalledWith(1011, expect.any(String))
})
