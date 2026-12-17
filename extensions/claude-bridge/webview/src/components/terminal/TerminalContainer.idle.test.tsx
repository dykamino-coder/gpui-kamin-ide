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

it('a dormant chat says when its console starts and runs no bar', async () => {
  const root = await show({ status: 'disconnected', dormant: true })
  expect(root.textContent).toContain('starts when you send a message')
  expect(running(root)).toBe(false)
})

it('a chat that is not connected runs no bar', async () => {
  const root = await show({ status: 'disconnected' })
  expect(root.textContent).toContain('Not connected')
  expect(running(root)).toBe(false)
})

it.each(['connecting', 'connected'] as const)('a chat that is %s and has no output yet runs the bar', async status => {
  const root = await show({ status, sessionId: 'runtime' })
  expect(root.textContent).toContain('Connecting to session')
  expect(running(root)).toBe(true)
})
