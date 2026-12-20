// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { activeTabId } from '../../signals/tabs'
import { ToolsUsagePanel } from './ToolsUsagePanel'

const bridge = vi.hoisted(() => ({
  onToolUsageOpen: vi.fn((_open: (name: string) => void) => () => {}),
  getToolUsageEntries: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  activeTabId.value = null
  vi.clearAllMocks()
})

it('closes tool details when switching tabs without fetching them for the next tab', async () => {
  let reply!: (entries: unknown[]) => void
  bridge.getToolUsageEntries.mockReturnValue(new Promise(resolve => { reply = resolve }))
  activeTabId.value = 'first'
  act(() => render(<ToolsUsagePanel />, root))
  act(() => bridge.onToolUsageOpen.mock.lastCall![0]('Read'))
  expect(bridge.getToolUsageEntries.mock.calls).toEqual([['first', 'Read']])
  act(() => { activeTabId.value = 'second' })
  await act(async () => { reply([]) })
  expect(bridge.getToolUsageEntries.mock.calls).toEqual([['first', 'Read']])
  // The empty panel is one status line; its tab already says "Tools".
  expect(root.textContent).toBe('No tool calls yet.')
})
