// @vitest-environment jsdom
// A reloaded page opens a chat with its newest rows only. The reader who was
// further up comes back to the same row.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { appendJsonlEntries, clearJsonlEntries, getJsonlGeneration, prependJsonlEntries } from '../../signals/jsonl'
import { withGaps } from '../../signals/history-gaps'
import { heldRows } from '../../signals/jsonl-store'
import { placeOnTheWay, restoredPlaces } from '../../signals/restored-places'
import { bindPlaces, rememberScroll, restorePlaces, save, tabScrollMemory } from '../../signals/scroll-memory'
import { activeTabId, tabs } from '../../signals/tabs'
import type { JsonlEntryData } from '../../types/jsonl'
import { useReachedPlace } from './reach-place'
import { INITIAL_RENDER_CAP } from './render-window'
import { useRowWindow, useWindowOfTab } from './row-window'

vi.mock('../../lib/webview-api', () => ({ vscodeApi: { getState: () => ({}), setState: vi.fn() } }))

const TAB = 'T'
const row = (i: number) => ({
  type: 'user', uuid: `r${i}`, _pos: i * 10, _posEnd: i * 10 + 10, message: { role: 'user', content: `line ${i}` },
}) as unknown as JsonlEntryData
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(from + i))
const at = (i: number, span?: [number, number]) => ({ scrollTop: 40, atBottom: false, changedAt: 1, anchor: { key: `r${i}`, offset: -8, span } })

/** A server with the lines 0–999, `size` of them a page. */
function chat(size = 200) {
  const asked: number[] = []
  let answer: ((tab: string, page: object) => void) | undefined
  let cap = 0
  const page = {
    onOlderPage: (cb: typeof answer) => { answer = cb; return () => { answer = undefined } },
    loadOlderPage(_tab: string, before: number) {
      asked.push(before)
    },
  }
  const reply = () => {
    const before = asked.at(-1)!
    const from = Math.max(0, before / 10 - size)
    act(() => answer?.(TAB, { beforePos: before, nextPos: from * 10, records: rows(from, before / 10) }))
  }
  function Chat({ held }: { held: number }) {
    const window = useRowWindow()
    const hasRows = held > 0
    useReachedPlace({ bridge: page as unknown as KaminBridgeApi, tab: TAB, hasRows, archived: false, generation: getJsonlGeneration(TAB) })
    useWindowOfTab(window, TAB, hasRows)
    cap = window.cap
    return null
  }
  const root = document.createElement('div')
  const show = () => act(() => render(<Chat held={heldRows(TAB).length} />, root))
  return { asked, reply, show, cap: () => cap, end: () => act(() => render(null, root)) }
}

const drawn = () => withGaps(TAB, [...heldRows(TAB)]).map((r) => r.uuid)

afterEach(() => {
  save()
  bindPlaces()
  clearJsonlEntries(TAB)
  tabScrollMemory.clear()
  tabs.value = []
  activeTabId.value = null
})

function open(place: ReturnType<typeof at>, size?: number) {
  tabs.value = [{ id: TAB }] as typeof tabs.value
  activeTabId.value = TAB
  restorePlaces([[TAB, place]])
  const it = chat(size)
  it.show()
  expect(it.cap()).toBe(INITIAL_RENDER_CAP)
  appendJsonlEntries(TAB, rows(800, 1000))
  it.show()
  return it
}

it('draws as far as the row when the rows come after the place', () => {
  const it = open(at(900, [9000, 9480]))
  expect(it.cap()).toBeGreaterThanOrEqual(100)
  expect(it.asked).toEqual([])
  it.end()
})

it('reads the part of the history around a row that is not among the newest', () => {
  const it = open(at(500, [5000, 5480]))
  expect(it.asked).toEqual([5480])
  expect(placeOnTheWay(TAB)).toBe(true)
  const revision = restoredPlaces.value.get(TAB)!
  it.reply()
  expect(placeOnTheWay(TAB)).toBe(false)
  expect(restoredPlaces.value.get(TAB)).toBe(revision + 1)
  const shown = drawn()
  expect(shown[0]).toBe('r348')
  // What was not read is a gap between the two parts, not a silent joint.
  expect(shown.slice(200, 202)).toEqual(['gap:5470', 'r800'])
  expect(shown).toHaveLength(401)
  it.show()
  expect(it.cap()).toBeGreaterThanOrEqual(400 - 152)
  expect(it.asked).toHaveLength(1)
  it.end()
})

it('goes on to the row when a page ends below it', () => {
  const it = open(at(500, [5000, 5480]), 20)
  it.reply()
  expect(heldRows(TAB)).toHaveLength(200)
  it.reply()
  it.reply()
  expect(it.asked).toEqual([5480, 5280, 5080])
  expect(drawn().slice(0, 1)).toEqual(['r488'])
  it.end()
})

it('keeps the gap when an older page came while the place was read', () => {
  const it = open(at(500, [5000, 5480]))
  // A tall screen is filled from the end of the chat at the same time.
  prependJsonlEntries(TAB, rows(700, 800))
  it.reply()
  expect(drawn().slice(199, 202)).toEqual(['r547', 'gap:5470', 'r700'])
  it.end()
})

it('leaves no gap where the parts meet', () => {
  const it = open(at(790, [7900, 8000]))
  it.reply()
  expect(drawn()).toEqual(rows(600, 1000).map((r) => r.uuid))
  it.end()
})

it('keeps the chat as it is for a reader who moved meanwhile, and for a row of another transcript', () => {
  const it = open(at(500, [5000, 5480]))
  rememberScroll(TAB, { scrollTop: 70, atBottom: false, anchor: { key: 'r990', offset: 0 } })
  it.reply()
  expect(heldRows(TAB)).toHaveLength(200)
  it.end()
  expect(placeOnTheWay(TAB)).toBe(false)
  tabScrollMemory.clear()
  restorePlaces([[TAB, at(5, [9000, 9480])]])
  const again = chat()
  again.show()
  expect(again.asked).toEqual([])
  again.end()
})

it('saves where the row is in the transcript', () => {
  tabs.value = [{ id: TAB }] as typeof tabs.value
  appendJsonlEntries(TAB, rows(800, 1000))
  const sent = vi.fn()
  bindPlaces(sent)
  rememberScroll(TAB, { scrollTop: 10, atBottom: false, anchor: { key: 'r820', offset: 3 } })
  save()
  expect(sent.mock.calls[0]![0].reading.places[0][1].anchor).toEqual({ key: 'r820', offset: 3, span: [8200, 8680] })
  rememberScroll(TAB, { scrollTop: 10, atBottom: false, anchor: { key: 'r999', offset: 3 } })
  save()
  expect(sent.mock.calls[1]![0].reading.places[0][1].anchor.span).toEqual([9990, 10000])
})
