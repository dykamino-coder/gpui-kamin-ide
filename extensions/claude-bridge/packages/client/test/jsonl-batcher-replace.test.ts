import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { JsonlBatcher } from '../host/jsonl-batcher.js'
import type { WindowPort } from '../session/tab-ports.js'

// Live, 6.3.274: a chat opened from the history went empty for 100 ms to 0.8 s
// at its first message, because its wipe left one batch before its rows.
let shown: unknown[]
let batcher: JsonlBatcher
beforeEach(() => {
  vi.useFakeTimers()
  shown = []
  const window = { isDestroyed: () => false, webContents: { send: (channel: string, _tab: string, rows: unknown[]) => shown.push([channel, rows.length]) } }
  batcher = new JsonlBatcher(window as unknown as WindowPort, 'tab')
})
afterEach(() => { vi.useRealTimers() })
const wipe = () => shown.push('wipe')
const row = (uuid: string) => ({ type: 'user', uuid })

it('wipes the old rows together with the first new ones', () => {
  batcher.queueMain([row('old')])
  batcher.replaceMain(wipe)
  vi.advanceTimersByTime(400)
  expect(shown).toEqual([])
  batcher.queueMain([row('a'), row('b')])
  vi.advanceTimersByTime(50)
  expect(shown).toEqual(['wipe', ['jsonl-entries', 2]])
  vi.advanceTimersByTime(5_000)
  expect(shown).toHaveLength(2)
})

it('wipes at the end of an empty replay, and at the latest after a second', () => {
  batcher.replaceMain(wipe)
  batcher.flushMain()
  expect(shown).toEqual(['wipe'])
  batcher.replaceMain(wipe)
  vi.advanceTimersByTime(1_000)
  expect(shown).toEqual(['wipe', 'wipe'])
})

it('wipes at once in a muted tab, and once when a tab is muted meanwhile', () => {
  batcher.replaceMain(wipe)
  batcher.setMuted(true)
  expect(shown).toEqual(['wipe'])
  batcher.replaceMain(wipe)
  expect(shown).toEqual(['wipe', 'wipe'])
  vi.advanceTimersByTime(5_000)
  expect(shown).toHaveLength(2)
})

it('a cleared tab announces nothing later', () => {
  batcher.replaceMain(wipe)
  batcher.clear()
  vi.advanceTimersByTime(5_000)
  expect(shown).toEqual([])
})