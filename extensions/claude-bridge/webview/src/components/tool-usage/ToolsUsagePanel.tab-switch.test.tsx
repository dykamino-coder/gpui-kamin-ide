// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { activeTabId } from '../../signals/tabs'
import { ToolsUsagePanel } from './ToolsUsagePanel'
import { acceptToolUsage, resetToolUsage } from '../../signals/tool-usage'

const bridge = vi.hoisted(() => ({
  onToolUsageOpen: vi.fn((_open: (name: string) => void) => () => {}),
  getToolUsageEntries: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  activeTabId.value = null
  resetToolUsage('second')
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
  expect(root.textContent).toBe('Loading tool history…')
  act(() => acceptToolUsage('second', undefined))
  expect(root.textContent).toBe('No calls in the loaded window.')
  act(() => acceptToolUsage('second', []))
  expect(root.textContent).toBe('No tool calls yet.')
})

it('labels a partial list separately from the full number of calls', async () => {
  activeTabId.value = 'second'
  acceptToolUsage('second', [{ name: 'Read', count: 80, failed: 2, lastTs: '' }])
  let reply!: (entries: unknown[]) => void
  bridge.getToolUsageEntries.mockReturnValue(new Promise(resolve => { reply = resolve }))
  act(() => render(<ToolsUsagePanel />, root))
  expect(root.textContent).toContain('80 calls')
  act(() => root.querySelector('button')!.click())
  await act(async () => {
    reply([])
    await bridge.getToolUsageEntries.mock.results[0].value
  })
  expect(root.textContent).toContain('80 calls total · Recent entries only')
  expect(root.textContent).toContain('No calls of this tool in the loaded window.')
})
