import { afterEach, expect, it, vi } from 'vitest'
import type { LayoutState } from '@kamin/bridge-contracts/types'
import { tabs, activeTabId } from './tabs'
import { bindPlaces, rememberScroll, restorePlaces, save, tabScrollMemory } from './scroll-memory'
import { stepChoiceKey } from './turn-steps'

vi.mock('../lib/webview-api', () => ({ vscodeApi: { getState: () => ({}), setState: vi.fn() } }))

const place = (scrollTop: number) => ({ atBottom: false, scrollTop, anchor: { key: 'same', offset: -8 } })
function open(conversationId?: string) {
  tabs.value = [{ id: 'T', conversationId }] as typeof tabs.value
  activeTabId.value = 'T'
}
afterEach(() => {
  save()
  bindPlaces()
  tabScrollMemory.clear()
  tabs.value = []
  activeTabId.value = null
})

it('flushes both owners when the tab branches before the write', () => {
  const sent: LayoutState[] = []
  bindPlaces(patch => sent.push(patch))
  open('A')
  const first = stepChoiceKey('same')
  rememberScroll('T', place(81))
  open('B')
  expect(stepChoiceKey('same')).not.toBe(first)
  expect(tabScrollMemory.get('T')).toBeUndefined()
  rememberScroll('T', place(212))
  save()
  expect(sent[0]?.reading?.places?.map(([id, p]) => [id, p.scrollTop])).toEqual([['chat:A', 81], ['chat:B', 212]])
})

it('compares dates within the same conversation even before tabs have loaded', () => {
  open('A')
  rememberScroll('T', place(81))
  restorePlaces([['T', { ...place(212), changedAt: 1 }]], [{ id: 'T', conversationId: 'B' }])
  open('B')
  expect(tabScrollMemory.get('T')?.scrollTop).toBe(212)
  open('A')
  expect(tabScrollMemory.get('T')?.scrollTop).toBe(81)
})
