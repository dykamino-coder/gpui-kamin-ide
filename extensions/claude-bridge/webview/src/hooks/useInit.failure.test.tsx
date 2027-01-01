// @vitest-environment jsdom
// A start-up that failed is not an empty workspace (W32), and a restore of
// pins and order that failed is said, not swallowed (W35).
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { bridge, flush, startPage } from './init.test-support'
import { initFailure, initializing } from '../signals/ui'
import { tabs, activeTabId } from '../signals/tabs'
import { savedTabsUnread } from '../lib/tabs-read'
import { tabsPersistState } from '../lib/tabs-persist'

beforeEach(savedTabsUnread)
afterEach(() => {
  vi.useRealTimers()
  delete (window as { kaminBridge?: unknown }).kaminBridge
})

it('a session list that failed to load is a visible failure with Retry that keeps what was already read', async () => {
  const api = bridge({ listTabs: vi.fn().mockRejectedValueOnce(new Error('host refused')).mockResolvedValue([{ id: 'a', label: 'A', status: 'connected', createdAt: '2026-12-01' }]) })
  await startPage(api)
  expect(initializing.value).toBe(false)
  expect(initFailure.value?.stage).toBe('tab:list')
  expect(initFailure.value?.reason).toContain('host refused')

  act(() => initFailure.value!.retry())
  await flush()
  expect(initFailure.value).toBeNull()
  expect(activeTabId.value).toBe('a')
  expect(api.getConfig, 'the config already read is kept').toHaveBeenCalledTimes(1)
})

it('pins and order that could not be read are reported, not silently reset', async () => {
  const api = bridge({ restoreTabsState: vi.fn(async () => { throw new Error('tabs state unreadable') }) })
  ;(window as { kaminBridge?: unknown }).kaminBridge = api
  await startPage(api)
  expect(tabsPersistState.value.restoreError).toContain('tabs state unreadable')
  expect(api.showNotification).toHaveBeenCalled()
  expect(initFailure.value, 'the sessions themselves loaded').toBeNull()
})

it('five lost pin replies leave the chat usable and the next reveal restores pins without a write', async () => {
  vi.useFakeTimers()
  const restoreTabsState = vi.fn(() => new Promise<unknown>(() => {}))
  const saveTabsState = vi.fn()
  const api = bridge({ restoreTabsState, saveTabsState })
  ;(window as { kaminBridge?: unknown }).kaminBridge = api
  await startPage(api)
  expect(initializing.value).toBe(false)
  expect(api.getActiveTab).toHaveBeenCalledTimes(1)
  expect(tabs.peek().map(tab => tab.id)).toEqual(['a'])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(restoreTabsState).toHaveBeenCalledTimes(5)
  expect(tabsPersistState.peek().restoreError).toContain('5 attempts')
  restoreTabsState.mockResolvedValue([{ id: 'old', title: 'a', cwd: '', pinned: true, order: 0 }])
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  expect(tabs.peek()[0]?.pinned).toBe(true)
  expect(tabsPersistState.peek().restoreError).toBeNull()
  expect(saveTabsState).not.toHaveBeenCalled()
  document.dispatchEvent(new Event('visibilitychange'))
  expect(restoreTabsState).toHaveBeenCalledTimes(6)
})
