// @vitest-environment jsdom
// A start-up that failed is not an empty workspace (W32), and a restore of
// pins and order that failed is said, not swallowed (W35).
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

vi.mock('../lib/bridge-transport', () => ({ snd() {}, sub: () => () => {} }))
vi.mock('../lib/webview-api', async original => ({ ...await original<typeof import('../lib/webview-api')>(), isBrowserHost: () => true }))
import { useInit } from './useInit'
import { initFailure, initializing } from '../signals/ui'
import { tabs, activeTabId } from '../signals/tabs'
import { savedTabsUnread } from '../lib/tabs-read'
import { tabsPersistState } from '../lib/tabs-persist'

const flush = async () => { for (let i = 0; i < 10; i++) await act(() => Promise.resolve()) }

function bridge(over: Partial<Record<string, unknown>> = {}) {
  return {
    listSkills: vi.fn(async () => []),
    getLayout: vi.fn(async () => ({})),
    setLayout: vi.fn(),
    getConfig: vi.fn(async () => ({ serverUrl: 'http://x', token: 't' })),
    listTabs: vi.fn(async () => [{ id: 'a', label: 'A', status: 'connected', createdAt: '2026-12-01' }]),
    restoreTabsState: vi.fn(async () => []),
    getActiveTab: vi.fn(async () => 'a'),
    requestJsonlReplay: vi.fn(),
    showNotification: vi.fn(),
    ...over,
  }
}
function Probe({ api }: { api: ReturnType<typeof bridge> }) {
  useInit(api as unknown as KaminBridgeApi, 'chat')
  return null
}

let root: HTMLDivElement
beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  savedTabsUnread()
  initializing.value = true
  initFailure.value = null
  tabs.value = []
  activeTabId.value = null
})
afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
  root.remove()
  delete (window as { kaminBridge?: unknown }).kaminBridge
})

it('a session list that failed to load is a visible failure with Retry that keeps what was already read', async () => {
  const api = bridge({ listTabs: vi.fn().mockRejectedValueOnce(new Error('host refused')).mockResolvedValue([{ id: 'a', label: 'A', status: 'connected', createdAt: '2026-12-01' }]) })
  act(() => render(<Probe api={api} />, root))
  await flush()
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
  act(() => render(<Probe api={api} />, root))
  await flush()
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
  act(() => render(<Probe api={api} />, root))
  await flush()
  expect(initializing.value).toBe(false)
  expect(api.getActiveTab).toHaveBeenCalledTimes(1)
  expect(tabs.peek().map(tab => tab.id)).toEqual(['a'])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(restoreTabsState).toHaveBeenCalledTimes(5)
  expect(tabsPersistState.peek().restoreError).toContain('5 attempts')
  restoreTabsState.mockResolvedValue([{ id: 'old', title: 'A', cwd: '', pinned: true, order: 0 }])
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  expect(tabs.peek()[0]?.pinned).toBe(true)
  expect(tabsPersistState.peek().restoreError).toBeNull()
  expect(saveTabsState).not.toHaveBeenCalled()
  document.dispatchEvent(new Event('visibilitychange'))
  expect(restoreTabsState).toHaveBeenCalledTimes(6)
})
