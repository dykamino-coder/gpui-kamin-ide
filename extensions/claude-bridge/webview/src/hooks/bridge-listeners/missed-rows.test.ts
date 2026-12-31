import { beforeEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, clearJsonlEntries, clearRefillDebt, tabNeedsRefill } from '../../signals/jsonl'
import { behindTabs } from '../../signals/jsonl-window'
import { activeTabId } from '../../signals/tabs'
import type { JsonlEntryData } from '../../types/jsonl'
import { listenToMissedRows } from './missed-rows'
import type { ListenerPage } from './page'

const row = (uuid: string) => ({ uuid, type: 'user', _ord: 1 }) as unknown as JsonlEntryData
let tell: (tabIds: string[], due?: boolean) => void
const requestJsonlReplay = vi.fn()

beforeEach(() => {
  requestJsonlReplay.mockClear()
  for (const id of ['a', 'b']) { clearJsonlEntries(id); appendJsonlEntries(id, [row(`${id}1`)]); clearRefillDebt(id) }
  activeTabId.value = 'b'
  listenToMissedRows({ history: true, bridge: { requestJsonlReplay, onRowsMissed: (cb: typeof tell) => { tell = cb; return () => {} } } } as unknown as ListenerPage)
})

it('a chat with old rows is asked for again when it is shown, and says so until it is whole', () => {
  tell(['a', 'never read'], true)
  expect(requestJsonlReplay).not.toHaveBeenCalled()
  expect(tabNeedsRefill('a')).toBe(true)
  expect(tabNeedsRefill('never read')).toBe(false)
  expect([...behindTabs.value]).toEqual(['a'])
  clearRefillDebt('a')
  expect(behindTabs.value.size).toBe(0)
})

it('the chat on the screen is asked for at once, unless the host brings it or it was asked for', () => {
  tell(['b'], true)
  tell(['b'])
  expect(requestJsonlReplay).not.toHaveBeenCalled()
  clearRefillDebt('b')
  tell(['b'])
  expect(requestJsonlReplay.mock.calls).toEqual([['b']])
})
