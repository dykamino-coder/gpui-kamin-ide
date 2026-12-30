// A dormant restored tab survives an extension-host respawn still dormant: the
// replacement child must not attach it to its conversation on its own.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let storage: string
beforeEach(() => { storage = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-native-')) })
vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({
  ConnectionManager: class {
    status = 'disconnected'
    connect = vi.fn()
    reconnect = () => this.connect()
    setRendererMuted = vi.fn()
    getState = () => ({ status: this.status, authority: 'session', revision: 1 })
    getExtendedState = () => ({ status: this.status })
    getWorkspacePermission = () => undefined
    getPermissionSelection = () => undefined
    getEngine = () => 'claude' as const
  },
}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({
  syncUserData: vi.fn(),
  syncProjectData: vi.fn(),
  resetSyncTimers: vi.fn(),
}))
import { NativeRespawnState } from './native-respawn-state'
import { TabManager } from '@kamin/bridge-host/main/tab-manager'

afterEach(() => {
  delete process.env.KAMIN_EXTHOST_GENERATION
  vi.restoreAllMocks()
  fs.rmSync(storage, { recursive: true, force: true })
})
const cfg = () => ({ serverUrl: 'ws://synthetic', token: 'synthetic' })
const window = () => ({ isDestroyed: () => false, webContents: { send: vi.fn() } }) as any

describe('respawn keeps dormant tabs dormant', () => {
  it('saves the dormant flag and restores it; switching does not attach', async () => {
    process.env.KAMIN_EXTHOST_GENERATION = '1'
    const before = new TabManager(window())
    const id = before.resumeSession(
      { ...cfg(), cwd: '/p', conversationId: 'conv-1' },
      { background: true, dormant: true },
    )
    const state = new NativeRespawnState(storage, before, cfg, new Map(), new Map(), () => undefined)
    const rename = vi.spyOn(fs.promises, 'rename')
    await Promise.all([state.save(), state.save()])
    await state.save()
    expect(rename).toHaveBeenCalledOnce()

    process.env.KAMIN_EXTHOST_GENERATION = '2'
    const after = new TabManager(window())
    const restored = new NativeRespawnState(storage, after, cfg, new Map(), new Map(), () => undefined)
    expect(restored.restore([], undefined)).toBe(true)
    expect(after.isDormant(id)).toBe(true)
    after.switchTab(id)
    expect(after.getConnection(id)!.connect).not.toHaveBeenCalled()
  })
})

describe('a respawn while several chats are on the screen', () => {
  it('each of them comes back when its page is seen, but not one the person disconnected', async () => {
    process.env.KAMIN_EXTHOST_GENERATION = '1'
    const before = new TabManager(window())
    const open = (n: number) => before.resumeSession({ ...cfg(), cwd: '/p', conversationId: `conv-${n}` }, { background: true })
    const [front, beside, off] = [open(1), open(2), open(3)] as [string, string, string]
    before.switchTab(front)
    before.getConnection(off)!.disconnectForRebind = vi.fn()
    before.disconnectTab(off)
    await new NativeRespawnState(storage, before, cfg, new Map(), new Map(), () => undefined).save()

    process.env.KAMIN_EXTHOST_GENERATION = '2'
    const after = new TabManager(window())
    new NativeRespawnState(storage, after, cfg, new Map(), new Map(), () => undefined).restore([], undefined)
    const connected = () => [front, beside, off].map((id) => vi.mocked(after.getConnection(id)!.connect).mock.calls.length)
    expect(connected()).toEqual([1, 0, 0])
    for (const id of [front, beside, off]) after.attachDormant(id, true) // its page is on the screen
    expect(connected()).toEqual([1, 1, 0])
    after.switchTab(off)
    expect(connected()).toEqual([1, 1, 0])
    expect(after.listTabs().find(tab => tab.id === off)?.manuallyDisconnected).toBe(true)
    after.reconnectTab(off)
    expect(connected()).toEqual([1, 1, 1])
  })
})

describe('tab ids of the previous run', () => {
  it('names the native session each earlier tab showed, for frames replayed after a cold start', async () => {
    process.env.KAMIN_EXTHOST_GENERATION = '1'
    const before = new TabManager(window())
    const id = before.resumeSession({ ...cfg(), cwd: '/p', conversationId: 'conv-1' }, { background: true })
    await new NativeRespawnState(storage, before, cfg, new Map([[id, 'native-7']]), new Map(), () => undefined).save()
    // A cold start: a new process with a new tab manager, read before it saves its own.
    const next = new NativeRespawnState(storage, new TabManager(window()), cfg, new Map(), new Map(), () => undefined)
    expect(next.previousTabs()).toEqual(new Map([[id, 'native-7']]))
  })
})
