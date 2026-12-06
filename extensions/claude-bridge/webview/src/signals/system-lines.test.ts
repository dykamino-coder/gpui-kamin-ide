import { beforeEach, describe, expect, it, vi } from 'vitest'
import { storage } from '@bridge/storage'
import {
  HIDE_SYSTEM_LINES_KEY,
  activeSystemLineCount,
  hideSystemLines,
  hydrateHideSystemLines,
  readStoredHideSystemLines,
  resetHideSystemLinesState,
  setHideSystemLines,
} from './system-lines'
import { activeTabId } from './tabs'
import { appendJsonlEntries, clearJsonlEntries, jsonlEntriesByTab } from './jsonl'
import type { JsonlEntryData } from '../types/jsonl'

beforeEach(() => {
  storage.clear()
  resetHideSystemLinesState()
  activeTabId.value = null
  jsonlEntriesByTab.value = new Map()
  clearJsonlEntries('tab-a')
  clearJsonlEntries('tab-b')
})

describe('hideSystemLines preference and persistence', () => {
  it('defaults to true (hidden) when nothing is persisted', () => {
    expect(readStoredHideSystemLines()).toBe(true)
    expect(hideSystemLines.value).toBe(true)
  })

  it('persists toggle changes to webview storage and host layout ConfigStore', () => {
    const setLayout = vi.fn()

    setHideSystemLines(false, { setLayout })
    expect(hideSystemLines.value).toBe(false)
    expect(storage.getItem(HIDE_SYSTEM_LINES_KEY)).toBe('false')
    expect(readStoredHideSystemLines()).toBe(false)
    expect(setLayout).toHaveBeenCalledWith({ hideSystemLines: false })

    setHideSystemLines(true, { setLayout })
    expect(hideSystemLines.value).toBe(true)
    expect(storage.getItem(HIDE_SYSTEM_LINES_KEY)).toBe('true')
    expect(readStoredHideSystemLines()).toBe(true)
    expect(setLayout).toHaveBeenCalledWith({ hideSystemLines: true })
  })

  it('hydrates durable host layout value on startup', () => {
    expect(hideSystemLines.value).toBe(true)
    hydrateHideSystemLines(false)
    expect(hideSystemLines.value).toBe(false)
    expect(storage.getItem(HIDE_SYSTEM_LINES_KEY)).toBe('false')
  })

  it('ignores late hydration once the user has explicitly toggled', () => {
    setHideSystemLines(false)
    hydrateHideSystemLines(true)
    expect(hideSystemLines.value).toBe(false)
    expect(storage.getItem(HIDE_SYSTEM_LINES_KEY)).toBe('false')
  })

  it('keeps one client-wide toggle state across tab switches while counting per active tab', () => {
    const hookRow = (uuid: string, ord: number): JsonlEntryData =>
      ({
        type: 'system',
        subtype: 'hook_summary',
        uuid,
        _ord: ord,
        hookSummary: [{ kind: 'session-end', event: 'SessionEnd', source: 'user', reason: 'timeout' }],
      }) as unknown as JsonlEntryData

    appendJsonlEntries('tab-a', [hookRow('ha1', 1), hookRow('ha2', 2)])
    appendJsonlEntries('tab-b', [hookRow('hb1', 1)])

    activeTabId.value = 'tab-a'
    expect(activeSystemLineCount.value).toBe(2)

    setHideSystemLines(false)
    activeTabId.value = 'tab-b'
    expect(hideSystemLines.value).toBe(false)
    expect(activeSystemLineCount.value).toBe(1)
  })
})
