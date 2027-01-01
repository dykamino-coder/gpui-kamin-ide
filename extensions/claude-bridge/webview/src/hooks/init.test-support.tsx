// useInit in a page of its own, over a host that answers each start request.
// Import this before the hook's own modules.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

vi.mock('../lib/bridge-transport', () => ({ snd() {}, sub: () => () => {} }))
vi.mock('../lib/webview-api', async original => ({ ...await original<typeof import('../lib/webview-api')>(), isBrowserHost: () => true }))
import { activeTabId, tabs } from '../signals/tabs'
import { initFailure, initializing } from '../signals/ui'
import { useInit } from './useInit'

export const tab = (id: string) => ({ id, label: id, status: 'connected', createdAt: '2026-12-01' })

export function bridge<Over extends Partial<Record<string, unknown>>>(over: Over = {} as Over) {
  return {
    listSkills: vi.fn(async () => []),
    getLayout: vi.fn(async () => ({})),
    setLayout: vi.fn(),
    getConfig: vi.fn(async () => ({ serverUrl: 'http://x', token: 't' })),
    listTabs: vi.fn(async () => [tab('a')]),
    restoreTabsState: vi.fn(async () => []),
    getActiveTab: vi.fn(async () => 'a'),
    requestJsonlReplay: vi.fn(),
    showNotification: vi.fn(),
    ...over,
  }
}

export const flush = async () => { for (let i = 0; i < 30; i++) await act(() => Promise.resolve()) }

let root: HTMLDivElement
function Probe({ api }: { api: object }) {
  useInit(api as KaminBridgeApi, 'chat')
  return null
}
/** The page starts, and its first requests are answered. */
export async function startPage(api: object): Promise<void> {
  act(() => render(<Probe api={api} />, root))
  await flush()
}

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  initializing.value = true
  initFailure.value = null
  tabs.value = []
  activeTabId.value = null
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
})
