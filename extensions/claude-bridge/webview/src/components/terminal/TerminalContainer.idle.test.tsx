// @vitest-environment jsdom
// A Console with nothing to wait for draws no running bar: the bar's frames keep
// the renderer, the GPU process and the shell busy for as long as it shows
// (measured ~9.6 s CPU per minute on a dormant chat). It runs only while the
// chat really connects.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { activeTabId, tabs } from '../../signals/tabs'
import { setConsoleAsker } from '../../signals/terminal-cold'
import { setTabHibernation } from '../../signals/ui'
import { TerminalContainer } from './TerminalContainer'

vi.mock('../../lib/bridge-transport', () => ({ snd: () => {}, sub: () => () => {} }))
vi.mock('../../hooks/useTerminal', () => ({
  useTerminal: () => ({
    containerRef: { current: null }, terminalRef: { current: null },
    fitAddonRef: { current: null }, hasOutput: false,
  }),
}))
vi.mock('../../hooks/useTerminalResize', () => ({ useTerminalResize() {} }))

const roots: HTMLElement[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) { await act(() => render(null, root)); root.remove() }
  activeTabId.value = null
  tabs.value = []
  setTabHibernation('ours', null)
})

async function show(tab: Partial<TabInfo>): Promise<HTMLElement> {
  const root = document.createElement('div')
  document.body.append(root)
  roots.push(root)
  activeTabId.value = 'ours'
  tabs.value = [{ id: 'ours', engine: 'claude', ...tab } as TabInfo]
  await act(() => render(<TerminalContainer tabId="ours" active fill />, root))
  return root
}

const running = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[style]')].some(el => /animation:\s*kamin-sweep/.test(el.getAttribute('style') ?? ''))

it('a dormant chat shows the recent history until its console starts', async () => {
  const root = await show({ status: 'disconnected', dormant: true })
  expect(root.textContent).toContain('Starting the console')
  expect(root.textContent).not.toContain('asleep')
})

it.each(['claude', 'codex', 'antigravity'] as const)('a sleeping %s chat opens with recent history', async engine => {
  setTabHibernation('ours', 'asleep')
  const root = await show({ status: 'connected', sessionId: 'runtime', engine })
  expect(root.textContent).toContain('Starting the console')
  expect(root.textContent).not.toContain('asleep')
})

it('a console that appears asks for what its chat printed before', async () => {
  const asked: string[] = []
  setConsoleAsker(() => {}) // the earlier cases mounted theirs with nobody to ask
  setConsoleAsker(tabId => asked.push(tabId))
  try { await show({ status: 'connected', sessionId: 'runtime' }) } finally { setConsoleAsker(null) }
  expect(asked).toEqual(['ours'])
})

it('a chat that is not connected runs no bar', async () => {
  const root = await show({ status: 'disconnected' })
  expect(root.textContent).toContain('Not connected')
  expect(running(root)).toBe(false)
})

it.each(['connecting', 'connected'] as const)('a chat that is %s and has no output yet runs the bar', async status => {
  const root = await show({ status, sessionId: 'runtime' })
  expect(root.textContent).toContain('Starting the console')
  expect(running(root)).toBe(true)
})
