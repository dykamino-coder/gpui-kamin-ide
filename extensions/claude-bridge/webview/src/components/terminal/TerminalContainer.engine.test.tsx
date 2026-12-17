// @vitest-environment jsdom
// The console reads what it does from the engine's registry entry, never from
// an engine name: the mode action follows `consoleModeHint`, the waiting line
// names the engine's own CLI.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { KNOWN_ENGINES, type TabInfo } from '@kamin/bridge-contracts/types'
import { activeTabId, tabs } from '../../signals/tabs'
import { engines } from '../../signals/agent'
import { TerminalContainer } from './TerminalContainer'

const h = vi.hoisted(() => ({ ready: vi.fn(), hasOutput: true }))
vi.mock('../../lib/bridge-transport', () => ({ snd: h.ready, sub: () => () => {} }))
vi.mock('../../hooks/useTerminal', () => ({
  useTerminal: () => ({
    containerRef: { current: null }, terminalRef: { current: { focus() {} } },
    fitAddonRef: { current: null }, hasOutput: h.hasOutput,
  }),
}))
vi.mock('../../hooks/useTerminalResize', () => ({ useTerminalResize() {} }))

const roots: HTMLElement[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) { await act(() => render(null, root)); root.remove() }
  activeTabId.value = null
  tabs.value = []
  engines.value = KNOWN_ENGINES
  h.ready.mockReset()
  h.hasOutput = true
})
async function show(tab: Partial<TabInfo>): Promise<HTMLElement> {
  const root = document.createElement('div')
  document.body.append(root)
  roots.push(root)
  activeTabId.value = 'ours'
  tabs.value = [{ id: 'ours', sessionId: 'runtime', status: 'connected', ...tab } as TabInfo]
  await act(() => render(<TerminalContainer tabId="ours" active fill />, root))
  return root
}

it.each([
  ['a legacy tab that names no engine', {}],
  ['an engine whose registry entry gives its console a mode action', { engine: 'antigravity' as const }],
])('offers the console mode action for %s', async (_name, tab) => {
  engines.value = KNOWN_ENGINES.map(info => info.id === 'antigravity' ? { ...info, consoleModeHint: 'Shift+Tab changes the mode.' } : info)
  await show(tab)
  expect(h.ready).toHaveBeenCalledWith('permission-console:ready', 'ours', 'runtime')
})

it.each(KNOWN_ENGINES.filter(info => info.consoleWaitsForOutput))('the waiting line names $cliName', async info => {
  h.hasOutput = false
  const root = await show({ engine: info.id })
  expect(root.textContent).toContain(`${info.cliName} is connected. Waiting for console output.`)
})

it('the waiting line follows a registry that renames the CLI', async () => {
  engines.value = KNOWN_ENGINES.map(info => ({ ...info, consoleWaitsForOutput: true, cliName: `${info.name} CLI` }))
  h.hasOutput = false
  const root = await show({ engine: 'antigravity' })
  expect(root.textContent).toContain('Antigravity CLI is connected. Waiting for console output.')
})
