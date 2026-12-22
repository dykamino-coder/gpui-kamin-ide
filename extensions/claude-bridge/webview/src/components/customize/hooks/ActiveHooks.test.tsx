// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { activeTabId, tabs } from '../../../signals/tabs'
import { ActiveHooks } from './ActiveHooks'

const cache = vi.hoisted(() => ({ read: vi.fn(() => null), write: vi.fn() }))
vi.mock('../../../lib/panel-cache', () => ({ readPanelCache: cache.read, writePanelCache: cache.write }))
const container = document.createElement('div')

afterEach(() => {
  act(() => render(null, container))
  tabs.value = []
  activeTabId.value = null
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('loads hooks when the selected chat connects and discards a superseded session response', async () => {
  let complete!: (value: { hooks: never[] }) => void
  const active = vi.fn((session: string) => session === 'first'
    ? new Promise<{ hooks: never[] }>(resolve => { complete = resolve })
    : Promise.resolve({ hooks: [] }))
  window.kaminBridge = { hooksList: async () => ({ hooks: {} }), hooksActive: active } as unknown as typeof window.kaminBridge
  const setTab = async (sessionId?: string) => {
    await act(async () => {
      tabs.value = [{ id: 'tab', status: sessionId ? 'connected' : 'connecting', sessionId } as TabInfo]
      activeTabId.value = 'tab'
    })
  }
  await setTab()
  await act(async () => { render(<ActiveHooks />, container) })
  await vi.waitFor(() => expect(container.textContent).toContain('No connected chat'))
  expect(active).not.toHaveBeenCalled()
  await setTab('first')
  await vi.waitFor(() => expect(active).toHaveBeenCalledWith('first'))
  await setTab('second')
  await vi.waitFor(() => expect(active).toHaveBeenCalledWith('second'))
  expect(active.mock.calls).toEqual([['first'], ['second']])
  await act(async () => { complete({ hooks: [] }) })
  expect(cache.write.mock.calls).toHaveLength(1)
  expect(cache.write).toHaveBeenCalledWith('hooks.active.v2', expect.objectContaining({ sessionId: 'second' }))
  expect(container.textContent).toContain('No active hooks.')
})

it('says on the hook itself why it cannot be changed', async () => {
  const handler = (command: string) => ({ type: 'command', command })
  const hook = (command: string, source: object) => ({ event: 'Stop', matcherIdx: 0, handler: handler(command), source })
  window.kaminBridge = {
    hooksList: async () => ({ hooks: { Stop: [{ hooks: [handler('mine')] }] } }),
    hooksActive: async () => ({
      hooks: [
        hook('mine', { kind: 'user' }),
        hook('theirs', { kind: 'plugin', pluginId: 'kit' }),
        hook('shared', { kind: 'project', projectPath: '/work' }),
        hook('builtin', { kind: 'bridge' }),
      ],
    }),
  } as unknown as typeof window.kaminBridge
  tabs.value = [{ id: 'tab', status: 'connected', sessionId: 'first' } as TabInfo]
  activeTabId.value = 'tab'
  await act(async () => { render(<ActiveHooks />, container) })
  await vi.waitFor(() => expect(container.textContent).toContain('theirs'))
  const note = async (command: string) => {
    const label = [...container.querySelectorAll('*')].find(node => !node.children.length && node.textContent === command)!
    await act(async () => { label.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(container.querySelector('pre')!.textContent).toBe(command)
    return container.querySelector('[data-hook-read-only]')?.textContent
  }
  expect(await note('mine')).toBeUndefined()
  expect(await note('theirs')).toContain('comes from a plugin')
  expect(await note('shared')).toContain('comes from the project')
  expect(await note('builtin')).toContain('comes with Bridge')
})
