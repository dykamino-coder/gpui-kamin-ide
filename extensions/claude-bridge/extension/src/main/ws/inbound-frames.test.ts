// F20: a frame from the server that cannot be read, or whose handling throws,
// is reported by its channel and size (never its content) and the session is
// restored from the server instead of carrying on without the event.
import { afterEach, expect, it, vi } from 'vitest'
import { LOST_FRAME_RESYNC_MS, LostFrames, readFrame } from './inbound-frames'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './connection-manager'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'

it('tells a frame it could not read from one whose handling failed', () => {
  const seen: unknown[] = []
  expect(readFrame(Buffer.from('{"type":"jsonl:status","status":"watching"}'), (msg) => seen.push(msg))).toEqual({ kind: 'ok' })
  expect(seen).toEqual([{ type: 'jsonl:status', status: 'watching' }])
  const secret = '{"type":"session:output","data":"token-abc"'
  const malformed = readFrame(Buffer.from(secret), () => {})
  expect(malformed).toMatchObject({ kind: 'malformed', bytes: secret.length })
  expect(JSON.stringify(malformed)).not.toContain('token-abc')
  expect(readFrame(Buffer.from('[1]'), () => {})).toMatchObject({ kind: 'malformed' })
  const failed = readFrame(Buffer.from('{"type":"jsonl:entries","entries":["token-abc"]}'), () => { throw new Error('boom') })
  expect(failed).toEqual({ kind: 'failed', type: 'jsonl:entries', bytes: 48, error: 'boom' })
})

it('restores the session at most once per window; further losses are reported only', () => {
  const lost = new LostFrames()
  expect(lost.shouldResync(1000)).toBe(true)
  expect(lost.shouldResync(1000 + LOST_FRAME_RESYNC_MS - 1)).toBe(false)
  expect(lost.shouldResync(1000 + LOST_FRAME_RESYNC_MS)).toBe(true)
})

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
  internal.ws = socket
  internal.dispatchMessage({ type: 'session:created', sessionId: 'live' })
  return { m, internal, socket }
}

it('a lost event closes the socket so the reattach restores the session, and is logged without content', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { internal, socket } = manager()
  internal.lastHeartbeatAt = 0
  vi.spyOn(internal, 'dispatchMessage').mockImplementation(() => { throw new Error('handler bug') })
  internal.receiveFrame(Buffer.from('{"type":"jsonl:status","secret":"token-abc"}'))
  expect(internal.lastHeartbeatAt, 'a valid frame still proves the socket alive').toBeGreaterThan(0)
  expect(socket.close).toHaveBeenCalledWith(1011, expect.stringContaining('jsonl:status'))
  expect(String(error.mock.calls[0])).toContain('jsonl:status')
  expect(String(error.mock.calls)).not.toContain('token-abc')
})

it('an unreadable frame is not proof of life and also restores the session', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { internal, socket } = manager()
  internal.lastHeartbeatAt = 0
  internal.receiveFrame(Buffer.from('{not json'))
  expect(internal.lastHeartbeatAt).toBe(0)
  expect(socket.close).toHaveBeenCalledWith(1011, expect.any(String))
})
