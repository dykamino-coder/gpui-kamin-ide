// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./session-actions', () => ({ activateSession: vi.fn(), closeSession: vi.fn(), newSession: vi.fn(), renameSession: vi.fn(), wakeSession: vi.fn(), resumeSession: vi.fn() }))
import { tabs } from '../../signals/tabs'
import { SessionSidebar } from './SessionSidebar'
import { SessionTabs } from './SessionTabs'

const tab = (id: string, asks?: boolean) => ({ id, label: id, cwd: '/work', status: 'connected', createdAt: '2026-12-26T00:00:00Z', asks }) as never
afterEach(() => { act(() => render(null, document.body)); tabs.value = [] })

it('a chat that waits for the person has the same mark in the list and on its tab, until it no longer waits', () => {
  tabs.value = [tab('quiet'), tab('asker', true)]
  act(() => render(<><SessionTabs /><SessionSidebar /></>, document.body))
  const marks = (within: string) => [...document.querySelectorAll(`${within} [aria-label="Waiting for you"]`)]
  const [onTab, inList] = [marks('[role=tab]'), marks('.ws-session-row')]
  expect(onTab).toHaveLength(1)
  expect(onTab[0]!.closest('[role=tab]')!.textContent).toContain('asker')
  expect(inList).toHaveLength(1)
  expect(onTab[0]!.outerHTML).toBe(inList[0]!.outerHTML)
  act(() => { tabs.value = [tab('quiet'), tab('asker')] })
  expect([...marks('[role=tab]'), ...marks('.ws-session-row')]).toEqual([])
})
