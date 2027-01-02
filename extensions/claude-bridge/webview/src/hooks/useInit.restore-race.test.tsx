// @vitest-environment jsdom
// The page's tab list is the host's (tab-list-sync.ts). Restoring the saved
// pins and order at start-up only decorates it. Live 1.0.169: start-up read
// the host's list while it held 1 tab, the host restored 4 more and the page
// showed all 5, then the restore of pins finished and wrote the 1-tab list
// back; no later change event repaired it.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi, PersistedTabState, TabInfo } from '@kamin/bridge-contracts/types'

vi.mock('../lib/bridge-transport', () => ({ snd() {}, sub: () => () => {} }))
import { useInit } from './useInit'
import { initFailure, initializing } from '../signals/ui'
import { tabs, activeTabId, pinnedTabs, ghostPinnedTabs } from '../signals/tabs'
import { togglePinTab } from '../lib/tabs-persist'

const flush = async () => { for (let i = 0; i < 10; i++) await act(() => Promise.resolve()) }
const tab = (id: string): TabInfo =>
  ({ id, label: id, status: 'disconnected', createdAt: '2026-12-09', conversationId: `conv-${id}` }) as TabInfo

function Probe({ api }: { api: unknown }) {
  useInit(api as KaminBridgeApi, 'chat')
  return null
}

let root: HTMLDivElement
beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  initializing.value = true
  initFailure.value = null
  tabs.value = []
  activeTabId.value = null
  pinnedTabs.value = new Set()
  ghostPinnedTabs.value = []
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
})

it('a restore of pins finishing after the host restored more tabs keeps every tab the host holds', async () => {
  let restore!: (persisted: PersistedTabState[]) => void
  const api = {
    listSkills: vi.fn(async () => []),
    getLayout: vi.fn(async () => ({})),
    setLayout: vi.fn(),
    getConfig: vi.fn(async () => ({ serverUrl: 'http://x', token: 't' })),
    listTabs: vi.fn(async () => [tab('a')]),
    restoreTabsState: vi.fn(() => new Promise<PersistedTabState[]>((resolve) => (restore = resolve))),
    getActiveTab: vi.fn(async () => 'a'),
    requestJsonlReplay: vi.fn(),
    showNotification: vi.fn(),
  }
  act(() => render(<Probe api={api} />, root))
  await flush()
  expect(tabs.value.map((t) => t.id)).toEqual(['a'])

  // The host's change event while the saved state is still being read.
  tabs.value = [tab('a'), tab('b'), tab('c')]

  restore([
    { id: 'old-c', conversationId: 'conv-c', title: 'c', cwd: '', pinned: true, order: 0, topOrder: 0 },
    { id: 'old-a', conversationId: 'conv-a', title: 'a', cwd: '', pinned: false, order: 1, topOrder: 1 },
  ] as PersistedTabState[])
  await flush()

  expect(tabs.value.map((t) => t.id), 'the host list stays whole').toEqual(['a', 'b', 'c'])
  expect([...pinnedTabs.value], 'a pin matches a tab the host restored meanwhile').toEqual(['c'])
  expect(tabs.value.find((t) => t.id === 'c')?.pinned).toBe(true)
  expect(ghostPinnedTabs.value, 'a live tab is never also a sleeping pin').toEqual([])
})

it('a pin made while the page reads the start of another folder stays', async () => {
  const row = (pinned: boolean) => ({ id: 'a', conversationId: 'conv-a', title: 'a', cwd: '', pinned, order: 0, topOrder: 0 }) as PersistedTabState
  let onDisk = [row(false)]
  const start = () => ({ config: { serverUrl: 'http://x', token: 't' }, tabs: [tab('a')], persisted: onDisk, activeTabId: 'a' })
  let changeFolder!: () => void
  let answer: ((state: unknown) => void) | undefined
  const api = {
    listSkills: vi.fn(async () => []),
    setLayout: vi.fn(),
    getLayout: vi.fn(async () => ({})),
    getStartState: vi.fn().mockResolvedValueOnce(start()).mockImplementation(() => new Promise(resolve => (answer = resolve))),
    saveTabsState: vi.fn(async (list: PersistedTabState[]) => { onDisk = list; return { ok: true } }),
    onWorkspaceFolderChanged: (fn: () => void) => { changeFolder = fn; return () => {} },
    requestJsonlReplay: vi.fn(),
    showNotification: vi.fn(),
  }
  ;(window as unknown as { kaminBridge: unknown }).kaminBridge = api
  act(() => render(<Probe api={api} />, root))
  await flush()
  changeFolder()
  const old = start()
  act(() => togglePinTab('a'))
  answer!(old)
  await flush()
  expect([...pinnedTabs.value]).toEqual(['a'])
  await vi.waitFor(() => expect(onDisk.map(t => t.pinned)).toEqual([true]))

  // With nothing of its own to save the page takes what another page wrote.
  onDisk = [row(false)]
  changeFolder()
  answer!(start())
  await flush()
  expect([...pinnedTabs.value]).toEqual([])
})
