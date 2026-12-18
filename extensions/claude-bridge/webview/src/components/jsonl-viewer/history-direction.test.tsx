// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { useHistoryPaging } from './useHistoryPaging'
import { activeTabId } from '../../signals/tabs'
import { clearJsonlEntries, getJsonlGeneration, jsonlEntriesByTab, setHistoryDetached } from '../../signals/jsonl'
import type { JsonlEntryData } from '../../types/jsonl'

const root = document.createElement('div')
const tab = 'history-direction'
afterEach(() => {
  act(() => render(null, root))
  setHistoryDetached(tab, false)
  clearJsonlEntries(tab)
  activeTabId.value = null
})

it('fills a short window toward the requested direction instead of cycling back to older pages', () => {
  let receive!: (id: string, page: unknown) => void
  const loadOlderPage = vi.fn()
  const bridge = {
    loadOlderPage,
    onOlderPage: (fn: typeof receive) => { receive = fn; return () => {} },
  } as unknown as KaminBridgeApi
  let paging!: ReturnType<typeof useHistoryPaging>
  const navigation = { shift: () => false, preserve: () => {}, reset: () => {}, hasNewer: () => false }
  function Host() {
    paging = useHistoryPaging(bridge, tab, 'live', getJsonlGeneration(tab), navigation)
    return null
  }
  const row = (pos: number): JsonlEntryData => ({ type: 'user', uuid: String(pos), _pos: pos, message: { role: 'user', content: 'example' } })
  activeTabId.value = tab
  jsonlEntriesByTab.value = new Map([[tab, [row(1000)]]])
  act(() => render(<Host />, root))
  act(() => paging.older())
  act(() => receive(tab, { beforePos: 1000, records: [row(500)], nextPos: 500 }))
  act(() => paging.older())
  act(() => receive(tab, { beforePos: 500, records: [row(100)], nextPos: 100 }))
  expect(loadOlderPage).toHaveBeenCalledTimes(2)
  act(() => paging.newer())
  expect(paging.hasNewer()).toBe(false)
  act(() => paging.fill())
  expect(loadOlderPage).toHaveBeenCalledTimes(2)
  expect(jsonlEntriesByTab.peek().get(tab)?.map(row => row._pos)).toEqual([500, 1000])
})
