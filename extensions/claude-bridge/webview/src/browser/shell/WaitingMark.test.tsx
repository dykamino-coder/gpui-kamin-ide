// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./session-actions', () => ({ activateSession: vi.fn(), closeSession: vi.fn(), newSession: vi.fn(), renameSession: vi.fn(), wakeSession: vi.fn(), resumeSession: vi.fn() }))
import { tabs, pinnedTabs } from '../../signals/tabs'
import { SessionSidebar } from './SessionSidebar'
import { SessionTabs } from './SessionTabs'

const tab = (id: string, asks?: boolean) => ({ id, label: id, cwd: '/work', status: 'connected', createdAt: '2026-12-26T00:00:00Z', asks }) as never
afterEach(() => { act(() => render(null, document.body)); tabs.value = []; pinnedTabs.value = new Set() })

it('a chat that waits for the person has the same mark in the list and on its tab, until it no longer waits', () => {
  tabs.value = [tab('quiet'), tab('asker', true)]
  act(() => render(<><SessionTabs /><SessionSidebar /></>, document.body))
  const marks = (within: string) => [...document.querySelectorAll(`${within} [aria-label="Waiting for you"]`)]
  const [onTab, inList] = [marks('[role=tab]'), marks('.ws-session-row')]
  expect(document.querySelector('.ws-status')).toBeNull()
  expect(onTab).toHaveLength(1)
  expect(onTab[0]!.closest('[role=tab]')!.textContent).toContain('asker')
  expect(inList).toHaveLength(1)
  expect(onTab[0]!.outerHTML).toBe(inList[0]!.outerHTML)
  act(() => { tabs.value = [tab('quiet'), tab('asker')] })
  expect([...marks('[role=tab]'), ...marks('.ws-session-row')]).toEqual([])
})

it('puts a problem before waiting and pinning in both the list and tab', () => {
  tabs.value = [{ ...Object(tab('paused', true)), status: 'error', error: 'Account expired' }]
  pinnedTabs.value = new Set(['paused'])
  act(() => render(<><SessionTabs /><SessionSidebar /></>, document.body))
  expect(document.querySelector('[aria-label="Waiting for you"]')).toBeNull()
  for (const row of ['[role=tab]', '.ws-session-row']) {
    expect(document.querySelector(row + ' .connection-problem')?.getAttribute('data-tooltip')).toBe('Account expired')
  }
})

it('keeps the same chat tile around a pin and on its row', () => {
  tabs.value = [{ ...Object(tab('painted')), color: '#1278ab' }]
  pinnedTabs.value = new Set(['painted'])
  act(() => render(<><SessionTabs /><SessionSidebar /></>, document.body))
  const selector = '[data-tile="true"]'
  const tile = document.querySelector<HTMLElement>('[role=tab] ' + selector)!
  const row = document.querySelector<HTMLElement>('.ws-session-row ' + selector)!
  expect(tile.querySelector('.fa-thumbtack')).not.toBeNull()
  expect(tile.style.getPropertyValue('--chat-color')).toBe('#1278ab')
  expect(tile.style.getPropertyValue('--chat-color')).toBe(row.style.getPropertyValue('--chat-color'))
})

it('looks up a stored colour by its canonical key everywhere without changing it', () => {
  tabs.value = [{ ...Object(tab('blue')), color: '#89B4FA' }]
  pinnedTabs.value = new Set(['blue'])
  act(() => render(<><SessionTabs /><SessionSidebar /></>, document.body))
  const marks = document.querySelectorAll<HTMLElement>('[data-chat-tone="89b4fa"]')
  expect(marks).toHaveLength(2)
  for (const mark of marks) expect(mark.style.getPropertyValue('--chat-color')).toBe('#89B4FA')
})

it('keeps the difference at the start when duplicate chats change places', () => {
  const name = 'The same long session name in the same project'
  const pair = ['a', 'b'].map(id => ({ ...Object(tab(id)), sessionTitle: name }))
  tabs.value = pair
  act(() => render(<><SessionTabs /><SessionSidebar /></>, document.body))
  const label = (id: string) => document.querySelector('[data-tab-id="' + id + '"]')?.textContent
  expect(label('a')).toBe('1 · ' + name)
  expect(label('b')).toBe('2 · ' + name)
  act(() => { tabs.value = [...pair].reverse() })
  expect(label('a')).toBe('1 · ' + name)
  expect(document.querySelector('.ws-session-row')?.parentElement?.textContent).toContain('2 · ' + name)
})
