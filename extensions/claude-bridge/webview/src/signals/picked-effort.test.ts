import { expect, it, vi } from 'vitest'
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
import { effortShown } from '@kamin/bridge-client/composer'
import { engineInfo } from './agent'
import { pickedEffortByTab, pickedEffortFor } from './ui'

it('a level picked in one tab is never shown on another tab after a switch', () => {
  pickedEffortByTab.value = new Map([['tab-a', 'low']])
  const shown = (tabId: string) => effortShown(engineInfo('claude'), {}, pickedEffortFor(tabId)).value
  expect(shown('tab-a')).toBe('low')
  expect(shown('tab-b')).toBe('high')
})
