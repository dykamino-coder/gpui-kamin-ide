// A refused save of pins and order is visible and written again (W35).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scheduleSaveTabsState, tabsPersistState } from './tabs-persist'
import { setConfigAndHandleTokenChange } from './token-change'
import { ghostPinnedTabs, pinnedTabs } from '../signals/tabs'

const host = vi.hoisted(() => ({ browser: true }))
vi.mock('./webview-api', async original => ({ ...await original<typeof import('./webview-api')>(), isBrowserHost: () => host.browser }))

const g = globalThis as unknown as { window?: unknown }
let api: { saveTabsState: ReturnType<typeof vi.fn>; showNotification: ReturnType<typeof vi.fn> }
beforeEach(() => {
  vi.useFakeTimers()
  api = { saveTabsState: vi.fn(), showNotification: vi.fn() }
  g.window = { kaminBridge: api }
})
afterEach(() => {
  vi.useRealTimers()
  host.browser = true
  delete g.window
})

it('a save the host refuses is reported once and written again until it is confirmed', async () => {
  api.saveTabsState
    .mockResolvedValueOnce({ ok: false, error: 'disk full' })
    .mockRejectedValueOnce(new Error('transport closed'))
    .mockResolvedValue({ ok: true })
  scheduleSaveTabsState()
  await vi.advanceTimersByTimeAsync(250)
  expect(api.saveTabsState).toHaveBeenCalledTimes(1)
  expect(tabsPersistState.value.saveError).toContain('disk full')
  expect(tabsPersistState.value.saved).toBeLessThan(tabsPersistState.value.dirty)
  expect(api.showNotification).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(60_000)
  expect(api.saveTabsState.mock.calls.length).toBeGreaterThanOrEqual(3)
  expect(api.showNotification, 'one failure episode, one notice').toHaveBeenCalledTimes(1)
  expect(tabsPersistState.value.saveError).toBeNull()
  expect(tabsPersistState.value.saved).toBe(tabsPersistState.value.dirty)
})

it('says nothing of pins in the program, which keeps them itself, and goes on saving', async () => {
  host.browser = false
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  api.saveTabsState.mockResolvedValueOnce({ ok: false, error: 'disk full' }).mockResolvedValue({ ok: true })
  scheduleSaveTabsState()
  await vi.advanceTimersByTimeAsync(250)
  expect(tabsPersistState.value.saveError).toContain('disk full')
  expect(api.showNotification).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledWith('[bridge] Pinned sessions and order are not saved: disk full')
  await vi.advanceTimersByTimeAsync(3_000)
  expect(tabsPersistState.value.saveError).toBeNull()
  warn.mockRestore()
})

it('another token brings its own pins, and nothing is saved over them', async () => {
  const calls: string[] = []
  const pin = { id: 'b', title: 'Theirs', cwd: '/b', conversationId: 'conv-b', pinned: true, order: 0, topOrder: 0 }
  api.saveTabsState.mockImplementation(async () => { calls.push('save'); return { ok: true } })
  const bridge = {
    getConfig: async () => ({ token: 'first' }),
    setConfig: async () => { calls.push('config') },
    restoreTabsState: async () => { calls.push('restore'); return [pin] },
  }
  pinnedTabs.value = new Set(['a'])
  scheduleSaveTabsState()
  await setConfigAndHandleTokenChange(bridge, { token: 'second' })
  expect(calls).toEqual(['save', 'config', 'restore'])
  expect(pinnedTabs.value.size).toBe(0)
  expect(ghostPinnedTabs.value).toEqual([pin])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(calls).toEqual(['save', 'config', 'restore'])
})
