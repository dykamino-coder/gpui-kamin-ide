// @vitest-environment jsdom
// The button of a tab says by its sign whether the tab goes or stays asleep.
import { act } from 'preact/test-utils'
import { render } from 'preact'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ghostPinnedTabs, pinnedTabs, tabs } from '../../signals/tabs'
import { SessionTabs } from './SessionTabs'

let root: HTMLElement
const tab = (id: string) => ({ id, label: id, cwd: 'C:/Example', createdAt: '2027-01-02', conversationId: `conv-${id}`, engine: 'claude' })
const buttonOf = (row: Element) => row.querySelector<HTMLButtonElement>(':scope > button:last-child')!

beforeEach(() => {
  root = document.body.appendChild(document.createElement('div'))
  tabs.value = [tab('kept'), tab('loose')] as unknown as typeof tabs.value
  pinnedTabs.value = new Set(['kept'])
  ghostPinnedTabs.value = [{ id: 'asleep', title: 'Asleep', cwd: 'C:/Example', conversationId: 'conv-asleep', pinned: true, order: 0, topOrder: -1 }] as typeof ghostPinnedTabs.value
  act(() => { render(<SessionTabs />, root) })
})
afterEach(() => {
  act(() => { render(null, root) })
  root.remove()
  tabs.value = []; pinnedTabs.value = new Set(); ghostPinnedTabs.value = []
})

it('shows a plug only where the tab stays', () => {
  const sign = (row: string) => buttonOf(root.querySelector(row)!).querySelector('i')!.className
  expect(sign('[data-tab-id="kept"]')).toContain('fa-unplug')
  expect(sign('[data-tab-id="loose"]')).toContain('fa-xmark')
  expect(sign('.sleeping')).toContain('fa-xmark')
})

it('takes a sleeping tab away, but not by the second click of a double click', () => {
  const press = (detail: number) => act(() => {
    buttonOf(root.querySelector('.sleeping')!).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
  })
  press(2)
  expect(ghostPinnedTabs.value).toHaveLength(1)
  press(1)
  expect(ghostPinnedTabs.value).toHaveLength(0)
  expect(root.querySelector('.sleeping')).toBeNull()
})