// @vitest-environment jsdom
// W12: the console keeps a live terminal only for the shown tab and the few
// shown before it, not one per open tab.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { activeTabId, tabs } from '../../signals/tabs'
import { consolesHosted, warmTerminalTabs } from '../../signals/terminal-cold'
import { TerminalPanel } from './TerminalPanel'

const api = vi.hoisted(() => ({ showConsole: vi.fn(), warmSession: vi.fn(), submitText: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => api }))
const mounted = vi.hoisted(() => new Set<string>())
vi.mock('./TerminalContainer', async () => {
  const { useEffect } = await import('preact/hooks')
  return {
    TerminalContainer({ tabId }: { tabId: string }) {
      useEffect(() => { mounted.add(tabId); return () => { mounted.delete(tabId) } }, [tabId])
      return null
    },
  }
})

const roots: HTMLElement[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) { await act(() => render(null, root)); root.remove() }
  activeTabId.value = null
  tabs.value = []
  warmTerminalTabs(null, [])
  vi.clearAllMocks()
})

it('mounts terminals for the shown tab and the last ones shown, never for every tab', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  roots.push(root)
  tabs.value = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, status: 'connected' }) as TabInfo)
  activeTabId.value = 'a'
  await act(() => render(<TerminalPanel visible fill />, root))
  expect([...mounted]).toEqual(['a'])
  expect(consolesHosted()).toBe(true)
  for (const id of ['b', 'c', 'd']) await act(() => { activeTabId.value = id })
  expect([...mounted].sort()).toEqual(['b', 'c', 'd'])
  await act(() => render(null, root))
  expect(consolesHosted()).toBe(false)
})

it('sends from the output-only dock to its own chat and keeps each draft through startup and tab changes', () => {
  const root = document.createElement('div')
  document.body.append(root)
  roots.push(root)
  tabs.value = ['a', 'b'].map(id => ({ id, engine: 'codex', status: 'disconnected', dormant: true }) as TabInfo)
  activeTabId.value = 'a'
  act(() => render(<TerminalPanel visible={false} fill />, root))
  expect(api.warmSession).not.toHaveBeenCalled()
  act(() => render(<TerminalPanel visible fill />, root))
  expect(api.warmSession).toHaveBeenCalledWith('a')
  const field = () => root.querySelector('textarea')!
  const write = (text: string) => act(() => {
    field().value = text
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  const first = field()
  first.focus()
  write('a')
  act(() => { tabs.value = tabs.value.map(t => ({ ...t, dormant: false, status: 'connected' })) })
  expect(document.activeElement).toBe(first)
  write('a complete sentence')
  act(() => { activeTabId.value = 'b' })
  expect(field().value).toBe('')
  write('other')
  act(() => { activeTabId.value = 'a' })
  expect(field().value).toBe('a complete sentence')
  for (const flags of [{ shiftKey: true }, { isComposing: true }, {}]) {
    act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...flags })) })
  }
  expect(api.submitText.mock.calls.map(args => args.slice(0, 2))).toEqual([['a', 'a complete sentence']])
  expect(field().value).toBe('')
  act(() => { activeTabId.value = 'b' })
  expect(field().value).toBe('other')
})

it('counts only the front console and releases it behind another panel or in a minimized window', () => {
  const root = document.createElement('div')
  document.body.append(root)
  roots.push(root)
  tabs.value = ['a', 'b'].map(id => ({ id, status: 'connected' }) as TabInfo)
  activeTabId.value = 'a'
  act(() => render(<TerminalPanel visible fill />, root))
  act(() => { activeTabId.value = 'b' })
  const hide = (hidden: boolean) => act(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  try {
    hide(true)
    hide(false)
    act(() => render(<TerminalPanel visible={false} fill />, root))
    expect(api.showConsole.mock.calls).toEqual([
      ['a', true], ['a', false], ['b', true], ['b', false], ['b', true], ['b', false],
    ])
  } finally { Reflect.deleteProperty(document, 'hidden') }
})
