import { afterEach, expect, it, vi } from 'vitest'

// A message written while the chat was reconnecting waits in the host. When
// KaminIDE closes before the chat is back, the message was certainly not
// sent: it is given back (its chat's stored draft and a refused receipt the
// ledger files), not dropped to come back as "delivery is uncertain".

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'

const managers: ConnectionManager[] = []
afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
})

it('closing the app gives back what waited for the chat to reconnect', () => {
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const window = { webContents: { send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }) } }
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    window as unknown as BrowserWindow, 'tab', '00000000-0000-4000-8000-000000000001')
  managers.push(m)
  m.submitText('written while reconnecting', 'held-1')
  const waiting = sent.filter((e) => e.channel === 'session:submission').map((e) => e.args[1])
  expect(waiting).toEqual([expect.objectContaining({ id: 'held-1', state: 'queued' })])
  const before = sent.length
  m.dispose()
  const given = sent.slice(before).filter((e) => e.channel === 'session:submission').map((e) => e.args)
  expect(given).toEqual([
    ['tab', expect.objectContaining({ id: 'held-1', text: 'written while reconnecting', state: 'cancelled', rejected: true })],
  ])
  expect((given[0]![1] as { warning: string }).warning).toMatch(/closed/)
})
