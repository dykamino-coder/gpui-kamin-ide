// @vitest-environment jsdom
// A break in the history is read from the side its reader comes from.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const page = vi.hoisted(() => ({
  asked: [] as number[],
  answer: undefined as ((tab: string, page: object) => void) | undefined,
}))
vi.mock('../../lib/webview-api', () => ({ vscodeApi: { getState: () => ({}), setState: vi.fn() } }))
const bridge = {
  onOlderPage: (cb: typeof page.answer) => { page.answer = cb; return () => { page.answer = undefined } },
  loadOlderPage: (_tab: string, before: number) => { page.asked.push(before) },
} as unknown as KaminBridgeApi
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { continuesAfter, gapOf, withGaps } from '../../signals/history-gaps'
import { appendJsonlEntries, clearJsonlEntries } from '../../signals/jsonl'
import { heldRows } from '../../signals/jsonl-store'
import { activeTabId, tabs } from '../../signals/tabs'
import type { JsonlEntryData } from '../../types/jsonl'
import { HistoryGapRow } from './HistoryGapRow'

const TAB = 'T'
const STEP = 128 * 1024
/** Rows of `size` bytes each: `row(i)` begins at `i * size`. */
let size = 1024
const row = (i: number) => ({
  type: 'user', uuid: `r${i}`, _pos: i * size, _posEnd: (i + 1) * size, message: { role: 'user', content: `line ${i}` },
}) as unknown as JsonlEntryData
const rows = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => row(from + i))

const panel = document.createElement('div')
panel.className = 'chat-panel'
const root = document.createElement('div')
panel.append(root)
let gapTop = 0

const gap = () => withGaps(TAB, [...heldRows(TAB)]).flatMap((r) => gapOf(r) ?? [])[0]
/** The rows up to the break and from it on, by number. */
const parts = () => {
  const all = withGaps(TAB, [...heldRows(TAB)]).map((r) => String(r.uuid))
  const at = all.findIndex((id) => id.startsWith('gap:'))
  return at < 0 ? [all[0], all.at(-1), all.length] : [all[at - 1], all[at + 1]]
}
const draw = async () => {
  const now = gap()
  act(() => render(now ? <HistoryGapRow key={now.after} gap={now} /> : null, root))
  await act(() => new Promise<void>((done) => { setTimeout(done, 40) }))
}
/** A server that keeps `count` rows a page and drops a line cut by the end it was asked for. */
const reply = async (count = 200, chat: (i: number) => boolean = () => true) => {
  const before = page.asked.at(-1)!
  const end = Math.floor(before / size)
  const from = Math.max(0, end - count)
  await act(async () => {
    page.answer?.(TAB, { beforePos: before, nextPos: from * size, records: rows(from, end).filter((_, i) => chat(from + i)) })
    await new Promise((done) => setTimeout(done, 10))
  })
}

function open(lastHeld: number, next: number) {
  tabs.value = [{ id: TAB, status: 'connected' }] as typeof tabs.value
  activeTabId.value = TAB
  appendJsonlEntries(TAB, [...rows(lastHeld - 9, lastHeld + 1), ...rows(next, next + 10)])
  continuesAfter(TAB, rows(lastHeld - 9, lastHeld + 1), rows(next, next + 10))
}

beforeEach(() => {
  size = 1024
  page.asked = []
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this === panel ? { top: 0, bottom: 800 } : { top: gapTop, bottom: gapTop + 500 }) as DOMRect
  })
})
afterEach(() => {
  act(() => render(null, root))
  clearJsonlEntries(TAB)
  tabs.value = []
  activeTabId.value = null
  vi.restoreAllMocks()
})

it('goes on from the last row above for a reader who comes from there', async () => {
  open(99, 1000)
  gapTop = 700
  await draw()
  expect(page.asked).toEqual([100 * 1024 + STEP])
  await reply()
  expect(parts()).toEqual(['r227', 'r1000'])
  expect(heldRows(TAB)).toHaveLength(20 + 128)
  await draw()
  expect(page.asked.at(-1)).toBe(228 * 1024 + STEP)
})

it('goes on from the first row below for a reader who comes from there', async () => {
  open(99, 1000)
  gapTop = -900
  await draw()
  expect(page.asked).toEqual([1000 * 1024])
  await reply()
  expect(parts()).toEqual(['r99', 'r800'])
})

it('shows small rows only once they reach the last one above', async () => {
  size = 256
  open(99, 5000)
  gapTop = 700
  await draw()
  await reply()
  expect(parts()).toEqual(['r99', 'r5000'])
  await reply()
  await reply()
  expect(page.asked).toEqual([612 * 256, 412 * 256, 212 * 256])
  expect(parts()).toEqual(['r611', 'r5000'])
})

it('looks farther when nothing of the chat follows, and closes the break at its end', async () => {
  open(99, 700)
  gapTop = 700
  await draw()
  // The CLI's own records, which a page leaves out.
  await reply(200, (i) => i > 650)
  expect(page.asked.at(-1)).toBe(100 * 1024 + 4 * STEP)
  await reply(1000, (i) => i > 650)
  expect(page.asked.at(-1)).toBe(700 * 1024)
  await reply(1000, (i) => i > 650)
  expect(gap()).toBeUndefined()
  expect(parts()).toEqual(['r90', 'r709', 20 + 49])
})