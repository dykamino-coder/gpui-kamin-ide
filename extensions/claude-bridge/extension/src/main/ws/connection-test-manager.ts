import { afterEach, vi } from 'vitest'
import { ConnectionManager } from '@kamin/bridge-host/main/ws/kaminide-tab'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'
import { TabHooks } from '@kamin/bridge-client/host/tab-hooks'

/** The hooks every tab of a test gets; a fresh object per test. */
export let tabHooks = new TabHooks<ConnectionManager>()

const managers: ConnectionManager[] = []

export function manager(config: Partial<ConnectionConfig>) {
  const window = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const m = new ConnectionManager(
    { serverUrl: 'ws://synthetic', token: 'synthetic', ...config } as ConnectionConfig,
    window as unknown as BrowserWindow,
    'tab',
    '00000000-0000-4000-8000-000000000001',
    undefined,
    undefined,
    tabHooks,
  )
  managers.push(m)
  const frames: Array<Record<string, unknown>> = []
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    removeAllListeners: vi.fn(),
    on: vi.fn(),
    close: vi.fn(),
    terminate: vi.fn(),
  }
  const internal = m as any
  return { m, internal, frames, socket }
}

afterEach(() => {
  for (const m of managers.splice(0)) m.dispose()
  tabHooks = new TabHooks<ConnectionManager>()
})
