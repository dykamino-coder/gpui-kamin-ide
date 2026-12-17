import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

const managers: ConnectionManager[] = []
afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose()
})

// The usage chip (5h / 7D limits, context) comes from the server only when
// the CLI's status line changes. A reloaded chat page lost it until the next
// turn: the host now keeps the last snapshot and gives it back with the replay.
it('a reloaded chat gets the last usage snapshot back with its replay', () => {
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { webContents: { send: publish }, isDestroyed: () => false } as unknown as BrowserWindow, 'tab')
  managers.push(manager)
  const internal = manager as any
  internal.ws = { readyState: 1, bufferedAmount: 0, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
  const usage = { windows: [{ name: '7d', usedPercentage: 25, resetsAt: 1 }], contextPercent: 4 }
  internal.dispatchMessage({ type: 'session:usage', usage })
  publish.mockClear()
  manager.resendUsage()
  expect(publish).toHaveBeenCalledWith('session:usage', 'tab', usage)
})

it('nothing is sent before the server reported usage', () => {
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { webContents: { send: publish }, isDestroyed: () => false } as unknown as BrowserWindow, 'tab')
  managers.push(manager)
  manager.resendUsage()
  expect(publish).not.toHaveBeenCalled()
})
