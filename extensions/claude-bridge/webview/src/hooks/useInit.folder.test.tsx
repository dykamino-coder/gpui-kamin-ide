// @vitest-environment jsdom
// A page kept across a switch of the open folder re-reads, by the cold-start
// reads, everything that came from the folder; the folder's skills of the
// previous project are gone before the new ones arrive, and the sessions stay
// on screen instead of the start-up loader.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '../../shared/types'

vi.mock('../lib/bridge-transport', () => ({ snd() {}, sub: () => () => {} }))
import { useInit } from './useInit'
import { initializing, installedSkills } from '../signals/ui'
import { activeTabId, tabs } from '../signals/tabs'

const flush = async () => { for (let i = 0; i < 10; i++) await act(() => Promise.resolve()) }

function bridge() {
  let folderChanged: ((epoch: number) => void) | undefined
  let skills = [{ name: 'a-skill', description: 'from folder A', source: 'project' }]
  const api = {
    listSkills: vi.fn(async () => skills),
    getLayout: vi.fn(async () => ({})),
    setLayout: vi.fn(),
    getConfig: vi.fn(async () => ({ serverUrl: 'http://x', token: 't' })),
    listTabs: vi.fn(async () => [{ id: 'a', label: 'A', status: 'connected', createdAt: '2026-12-01' }]),
    restoreTabsState: vi.fn(async () => []),
    getActiveTab: vi.fn(async () => 'a'),
    requestTreeUpdate: vi.fn(),
    requestJsonlReplay: vi.fn(),
    showNotification: vi.fn(),
    onWorkspaceFolderChanged: vi.fn((callback: (epoch: number) => void) => {
      folderChanged = callback
      return () => { folderChanged = undefined }
    }),
  }
  return {
    api,
    switchFolder(next: typeof skills) { skills = next; folderChanged?.(1) },
    subscribed: () => folderChanged !== undefined,
  }
}
function Probe({ api }: { api: ReturnType<typeof bridge>['api'] }) {
  useInit(api as unknown as KaminBridgeApi, 'chat')
  return null
}

let root: HTMLDivElement
beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  initializing.value = true
  tabs.value = []
  activeTabId.value = null
  installedSkills.value = []
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
})

it('a folder switch repeats the cold-start reads and replaces the folder-derived skills', async () => {
  const f = bridge()
  act(() => render(<Probe api={f.api} />, root))
  await flush()
  expect(installedSkills.value.map((skill) => skill.name)).toContain('/a-skill')
  const reads = (name: keyof typeof f.api) => (f.api[name] as ReturnType<typeof vi.fn>).mock.calls.length
  const before = { config: reads('getConfig'), tabs: reads('listTabs'), active: reads('getActiveTab'), replay: reads('requestJsonlReplay') }

  let loaderShown = false
  const stop = initializing.subscribe((value) => { if (value) loaderShown = true })
  loaderShown = false
  act(() => f.switchFolder([]))
  expect(installedSkills.value).toEqual([])
  await flush()
  stop()

  expect(reads('getConfig')).toBe(before.config + 1)
  expect(reads('listTabs')).toBe(before.tabs + 1)
  expect(reads('getActiveTab')).toBe(before.active + 1)
  expect(reads('requestJsonlReplay')).toBe(before.replay + 1)
  expect(installedSkills.value).toEqual([])
  expect(loaderShown).toBe(false)
  expect(activeTabId.value).toBe('a')
})

it('the subscription ends with the page', async () => {
  const f = bridge()
  act(() => render(<Probe api={f.api} />, root))
  await flush()
  expect(f.subscribed()).toBe(true)
  act(() => render(null, root))
  expect(f.subscribed()).toBe(false)
})
