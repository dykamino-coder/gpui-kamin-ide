import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
import { ConnectionManager } from './kaminide-tab'

// A chat restored after a restart is dormant: it shows its history with no
// socket. The Agents reader opened in it selects a subagent then, and the
// server streams that file only to a session that was told which one.

const managers: ConnectionManager[] = []
afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose()
})

function dormant() {
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { webContents: { send: vi.fn() } } as unknown as BrowserWindow, 'tab')
  managers.push(manager)
  const internal = manager as any
  internal.announceExecutor = vi.fn()
  const frames: any[] = []
  const connect = () => {
    internal.ws = { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
    internal.dispatchMessage({ type: 'session:created', sessionId: 'tab' })
  }
  const selects = () => frames.filter((f) => f.type === 'jsonl:subagent-select').map((f) => f.agentId)
  return { manager, connect, selects }
}

it('sends the subagent a dormant chat\'s reader opened once the chat connects', () => {
  const f = dormant()
  f.manager.selectSubagent('a095ec804956abf0c')
  f.connect()
  expect(f.selects()).toEqual(['a095ec804956abf0c'])
})

it('sends nothing once the reader closed it', () => {
  const f = dormant()
  f.manager.selectSubagent('a095ec804956abf0c')
  f.manager.selectSubagent(null)
  f.connect()
  expect(f.selects()).toEqual([])
})
