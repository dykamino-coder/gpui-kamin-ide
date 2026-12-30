import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PersistedTabState, TabInfo } from '@kamin/bridge-contracts/types'
import { applyRestoredState, failTabsRestore, moveTopTab, tabsPersistState, togglePinTab } from './tabs-persist'
import { savedTabsUnread } from './tabs-read'
import { ghostPinnedTabs, pinnedTabs, tabs, topTabsOrder } from '../signals/tabs'

const g = globalThis as unknown as { window?: unknown }
const pin: PersistedTabState = { id: 'old', engine: 'claude', title: 'Pinned', cwd: '/a', conversationId: 'conv-a', pinned: true, order: 0, topOrder: 0 }
const row = (id: string, conversationId: string) => ({ id, conversationId, label: id, cwd: '/a', createdAt: id }) as TabInfo

beforeEach(() => {
  vi.useFakeTimers()
  savedTabsUnread()
  tabs.value = [row('a', 'conv-a'), row('b', 'conv-b')]
  topTabsOrder.value = []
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
it('a start reply carrying the pins ends the separate read even if every answer to it is lost', async () => {
  const restoreTabsState = vi.fn(() => new Promise<never>(() => {}))
  const saveTabsState = vi.fn(async () => ({ ok: true }))
  g.window = { kaminBridge: { restoreTabsState, saveTabsState } }
  togglePinTab('b')
  await vi.advanceTimersByTimeAsync(300)
  expect(restoreTabsState).toHaveBeenCalledTimes(1)
  expect(saveTabsState).not.toHaveBeenCalled()
  applyRestoredState([pin])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(restoreTabsState).toHaveBeenCalledTimes(1)
  expect(saveTabsState).toHaveBeenCalledTimes(1)
  expect([...pinnedTabs.peek()].sort()).toEqual(['a', 'b'])
  expect(tabsPersistState.peek().saveError).toBeNull()
  expect(tabsPersistState.peek().restoreError).toBeNull()
})

it('saves the visible drag order even if the pins arrive after the save timer', async () => {
  let reply!: (rows: PersistedTabState[]) => void
  const restoreTabsState = () => new Promise<PersistedTabState[]>(resolve => { reply = resolve })
  const saveTabsState = vi.fn(async (_rows: PersistedTabState[]) => ({ ok: true }))
  g.window = { kaminBridge: { restoreTabsState, saveTabsState } }
  moveTopTab('b', 'a')
  await vi.advanceTimersByTimeAsync(250)
  expect(topTabsOrder.peek()).toEqual(['b', 'a'])
  expect(saveTabsState).not.toHaveBeenCalled()
  tabs.value = [...tabs.peek(), row('c', 'conv-c')]
  reply([pin, { ...pin, id: 'old-b', conversationId: 'conv-b', pinned: false, topOrder: 1 },
    { ...pin, id: 'old-c', conversationId: 'conv-c', topOrder: 2 },
    { ...pin, id: 'asleep', conversationId: 'conv-d', topOrder: 3 }])
  await vi.advanceTimersByTimeAsync(0)
  expect(topTabsOrder.peek()).toEqual(['b', 'a', 'c'])
  expect(saveTabsState).toHaveBeenCalledTimes(1)
  expect(saveTabsState.mock.calls[0]![0].map(t => [t.id, t.topOrder, t.pinned])).toEqual([
    ['a', 1, true], ['b', 0, false], ['c', 2, true], ['asleep', 3, true],
  ])
})

it('restores the saved order when the person only pinned a tab', () => {
  togglePinTab('b')
  applyRestoredState([{ ...pin, topOrder: 1 }, { ...pin, id: 'old-b', conversationId: 'conv-b', pinned: false }])
  expect(topTabsOrder.peek()).toEqual(['b', 'a'])
  expect([...pinnedTabs.peek()].sort()).toEqual(['a', 'b'])
})

it('does not retry a pending save under a different account', async () => {
  let reply!: (rows: PersistedTabState[]) => void
  const restoreTabsState = vi.fn(() => new Promise<PersistedTabState[]>(resolve => { reply = resolve }))
  const saveTabsState = vi.fn()
  g.window = { kaminBridge: { restoreTabsState, saveTabsState } }
  togglePinTab('b')
  await vi.advanceTimersByTimeAsync(300)
  savedTabsUnread()
  pinnedTabs.value = new Set()
  applyRestoredState([])
  reply([pin])
  await vi.advanceTimersByTimeAsync(70_000)
  expect(pinnedTabs.peek().size).toBe(0)
  expect(saveTabsState).not.toHaveBeenCalled()
  expect(restoreTabsState).toHaveBeenCalledTimes(1)
})
