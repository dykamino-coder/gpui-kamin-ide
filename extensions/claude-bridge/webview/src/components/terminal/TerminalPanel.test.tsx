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
