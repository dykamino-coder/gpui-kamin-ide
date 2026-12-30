import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PersistedTabState, TabInfo } from '@kamin/bridge-contracts/types'
import { failTabsRestore, tabsPersistState, togglePinTab } from './tabs-persist'
import { ghostPinnedTabs, pinnedTabs, tabs } from '../signals/tabs'

const g = globalThis as unknown as { window?: unknown }
const pin: PersistedTabState = { id: 'old', engine: 'claude', title: 'Pinned', cwd: '/a', conversationId: 'conv-a', pinned: true, order: 0, topOrder: 0 }
const row = (id: string, conversationId: string) => ({ id, conversationId, label: id, cwd: '/a', createdAt: id }) as TabInfo

beforeEach(() => {
  vi.useFakeTimers()
  tabs.value = [row('a', 'conv-a'), row('b', 'conv-b')]
  pinnedTabs.value = new Set()
  ghostPinnedTabs.value = []
})
afterEach(() => {
  vi.useRealTimers()
  delete g.window
})

it('a page that could not read the saved pins reads them before it writes, and loses none', async () => {
  const saved: PersistedTabState[][] = []
  const restoreTabsState = vi.fn<() => Promise<PersistedTabState[]>>()
    .mockReturnValueOnce(new Promise(() => {}))
    .mockRejectedValueOnce(new Error('gone'))
    .mockResolvedValue([pin, { ...pin, id: 'asleep', conversationId: 'conv-c' }])
  g.window = { kaminBridge: { restoreTabsState, showNotification: vi.fn(), saveTabsState: async (list: PersistedTabState[]) => { saved.push(list); return { ok: true } } } }
  failTabsRestore('did not answer')
  togglePinTab('b')
  await vi.advanceTimersByTimeAsync(3_000)
  expect(restoreTabsState).toHaveBeenCalledTimes(2)
  expect(saved, 'nothing is written while the list is unknown').toEqual([])
  await vi.advanceTimersByTimeAsync(3_000)
  expect(saved).toHaveLength(1)
  expect(saved[0]!.filter(tab => tab.pinned).map(tab => tab.conversationId).sort()).toEqual(['conv-a', 'conv-b', 'conv-c'])
  expect(tabsPersistState.value.saveError).toBeNull()
})