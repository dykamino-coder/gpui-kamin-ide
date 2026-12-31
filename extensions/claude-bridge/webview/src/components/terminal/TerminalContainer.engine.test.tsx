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
import { beginEngineSwitch, endEngineSwitch, engineSwitchReached } from '../../signals/engine-switch'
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
  endEngineSwitch('ours')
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

it.each([
  ['a sleeping chat', { status: 'disconnected' as const, dormant: true }],
  ['a chat whose engine has printed nothing', { status: 'connected' as const }],
  ['a chat whose engine did not start', { status: 'error' as const, error: 'Codex did not start.' }],
])('%s that moves to another engine names that one, step by step', async (_name, tab) => {
  h.hasOutput = false
  const root = await show({ engine: 'codex', ...tab })
  const said = () => root.querySelector('[role="status"] span')?.textContent
  const before = tab.status === 'disconnected' ? 'Starting the console…' : 'Codex'
  expect(said()).toContain(before)
  await act(() => { beginEngineSwitch('ours', 'claude', 'claude-haiku-5-5', 'Claude') })
  expect(said()).toBe('Starting Claude…')
  await act(() => engineSwitchReached('ours', 'finishing'))
  expect(said()).toBe('Opening the chat in Claude…')
  await act(() => endEngineSwitch('ours')) // refused: the chat keeps its engine
  expect(said()).toContain(before)
})

it('a move to another engine does not cover what the console shows', async () => {
  const root = await show({ engine: 'codex' })
  await act(() => { beginEngineSwitch('ours', 'claude', 'claude-haiku-5-5', 'Claude') })
  expect(root.querySelector('[role="status"]')).toBeNull()
})
