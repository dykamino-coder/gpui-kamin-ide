// A chat's console output reaches the views under marks, and what the views
// report drawn goes back to the server as the count its CLI waits on.
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import { DRAWN_REPORT_STEP } from '@kamin/bridge-client/host'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'

const managers: ConnectionManager[] = []
afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
})

function manager() {
  const send = vi.fn()
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow, 'tab')
  managers.push(m)
  const frames: Array<Record<string, unknown>> = []
  const internal = m as any
  internal.session.link.adopt({
    readyState: 1, bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn(),
  })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live' })
  frames.length = 0
  const output = () => send.mock.calls.filter(([channel]) => channel === 'pty-output').map(([, ...args]) => args)
  return { m, internal, frames, output }
}

it('passes stamped console output on under a mark and reports what the views drew', () => {
  const { m, internal, frames, output } = manager()
  m.terminalDrawn('panel', 0)
  internal.session.dispatchMessage({ type: 'session:output', data: 'a', total: DRAWN_REPORT_STEP })
  expect(output()).toEqual([['tab', 'a', 1]])
  expect(frames).toEqual([])
  m.terminalDrawn('panel', 1)
  expect(frames).toEqual([{ type: 'session:drawn', total: DRAWN_REPORT_STEP }])
})

it('passes unstamped output on as before', () => {
  const { internal, output } = manager()
  internal.session.dispatchMessage({ type: 'session:output', data: 'notice' })
  expect(output()).toEqual([['tab', 'notice']])
})

it('stops waiting for a view that withdrew its console', () => {
  const { m, internal, frames } = manager()
  m.terminalDrawn('panel', 0)
  internal.session.dispatchMessage({ type: 'session:output', data: 'a', total: DRAWN_REPORT_STEP })
  m.terminalDrawn('panel', null)
  expect(frames).toEqual([{ type: 'session:drawn', total: DRAWN_REPORT_STEP }])
})
