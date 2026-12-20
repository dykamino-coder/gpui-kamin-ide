// A refused save of pins and order is visible and written again (W35).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scheduleSaveTabsState, tabsPersistState } from './tabs-persist'

const g = globalThis as unknown as { window?: unknown }
let api: { saveTabsState: ReturnType<typeof vi.fn>; showNotification: ReturnType<typeof vi.fn> }
beforeEach(() => {
  vi.useFakeTimers()
  api = { saveTabsState: vi.fn(), showNotification: vi.fn() }
  g.window = { kaminBridge: api }
})
afterEach(() => {
  vi.useRealTimers()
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
