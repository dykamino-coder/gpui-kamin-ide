// @vitest-environment jsdom
// An archived page is many screens tall. Drawing it in one task froze the chat
// for up to half a second, and so did drawing the pages already shown again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridge = vi.hoisted(() => ({
  listeners: new Set<(tabId: string, page: unknown) => void>(),
  loadOlderPage: vi.fn(),
  onOlderPage(fn: (tabId: string, page: unknown) => void) {
    bridge.listeners.add(fn)
    return () => bridge.listeners.delete(fn)
  },
}))
const drawnRows = vi.hoisted(() => [] as string[])
/** What one row costs, in ms. */
const clock = vi.hoisted(() => ({ now: 0, row: 0 }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))
// As pure as the real one: a row whose entry stays the same is not drawn again.
vi.mock('./JsonlEntry', async () => {
  const { memo } = await import('preact/compat')
  return {
    JsonlEntry: memo(({ entry }: { entry: { uuid: string } }) => {
      drawnRows.push(entry.uuid)
      clock.now += clock.row
      return <>{entry.uuid}</>
    }),
  }
})

import { dropSegmentIndex, setSegmentIndex } from '../../signals/all-segments'
import { getAgentColor } from '../../utils/agent-color'
import { ArchivePages } from './ArchivePages'
import { nextPortion } from './drawn-rows'

const TAB = 'tab'
const ROWS = 200
const panel = document.createElement('div')
panel.className = 'chat-panel'
const root = document.createElement('div')
panel.append(root)
let come!: (page: Element) => void
let frames: FrameRequestCallback[]

const pageAt = (cursor: number) => root.querySelector<HTMLElement>(`[data-cursor="${cursor}"]`)!
const read = (beforePos: number, nextPos: number, type = (_row: number) => 'user') => {
  come(pageAt(beforePos))
  const records = Array.from({ length: ROWS }, (_, i) => ({
    type: type(i), uuid: `${beforePos}-${i}`, _pos: nextPos + i, message: { role: type(i), content: `text ${i}` },
  }))
  act(() => { for (const fn of bridge.listeners) fn(TAB, { beforePos, nextPos, records }) })
}
const nextFrame = () => act(() => { for (const fn of frames.splice(0)) fn(0) })
const complete = (cursor: number) => pageAt(cursor).style.height === ''
const drawAll = (cursor: number) => {
  let count = 0
  for (; !complete(cursor) && count < ROWS; count++) nextFrame()
  return count
}

beforeEach(() => {
  frames = []
  drawnRows.length = 0
  clock.row = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('IntersectionObserver', class {
    constructor(notify: (events: object[]) => void) {
      come = (target) => act(() => notify([{ target, isIntersecting: true }]))
    }
    observe() {}
    disconnect() {}
  })
  act(() => render(<ArchivePages tab={TAB} before={5000} />, root))
})

afterEach(() => {
  act(() => render(null, root))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  dropSegmentIndex(TAB)
})

it('draws a page over several frames and gives it its height once, with the last row', () => {
  read(5000, 4000)
  expect(pageAt(5000).style.height, 'the space of the page is kept until it is complete').toBe('1px')
  const before = drawnRows.length
  nextFrame()
  expect(drawnRows.length - before).toBeLessThanOrEqual(64)
  expect(drawAll(5000)).toBeGreaterThan(1)
  expect(drawnRows).toHaveLength(ROWS)
  expect(pageAt(5000).querySelectorAll('[data-row-key]')).toHaveLength(ROWS)
  expect(pageAt(4000), 'the page before it can be asked for now').not.toBeNull()
})

it.each([true, false])('keeps the answers in the block that gives them their place (reader below: %s)', (below) => {
  if (!below) panel.getBoundingClientRect = () => ({ top: -100 }) as DOMRect
  read(5000, 4000, (row) => (row % 5 ? 'assistant' : 'user'))
  const first = root.querySelector('.asst-merge-container')!
  drawAll(5000)
  const blocks = [...pageAt(5000).querySelectorAll('.asst-merge-container')]
  expect(blocks.map((block) => block.querySelectorAll('[data-row-key]').length)).toEqual(Array(ROWS / 5).fill(4))
  expect(pageAt(5000).querySelectorAll('[data-row-key]')).toHaveLength(ROWS)
  expect(blocks, 'a block already shown is kept').toContain(first)
  expect(drawnRows, 'no row is drawn twice').toHaveLength(ROWS)
  delete (panel as Partial<HTMLElement>).getBoundingClientRect
})

it('starts with the rows next to the reader below the page', () => {
  read(5000, 4000)
  expect(drawnRows[0]).toBe(`5000-${ROWS - 8}`)
  expect(drawnRows).toHaveLength(8)
})

it('starts a page with as many rows as a frame of the page before could draw', () => {
  clock.row = 20
  read(5000, 4000)
  expect(drawnRows, 'nothing is known about the rows yet').toHaveLength(8)
  drawAll(5000)
  drawnRows.length = 0
  read(4000, 3000)
  expect(drawnRows, 'the task that receives the page draws one slow row').toHaveLength(1)
  clock.row = 0
  drawAll(4000)
  expect(drawnRows).toHaveLength(ROWS)
  drawnRows.length = 0
  read(3000, 2000)
  expect(drawnRows, 'rows are fast again').toHaveLength(8)
})
it('draws no row of the shown pages again when an older page arrives', () => {
  read(5000, 4000)
  drawAll(5000)
  drawnRows.length = 0
  read(4000, 3000)
  drawAll(4000)
  expect(drawnRows.filter((uuid) => uuid.startsWith('5000-'))).toEqual([])
  expect(drawnRows).toHaveLength(ROWS)
})

it('keeps an unrelated page intact when a tool result becomes available', () => {
  read(5000, 4000)
  drawAll(5000)
  drawnRows.length = 0
  come(pageAt(4000))
  const records = [
    { type: 'assistant', uuid: 'call', _pos: 3000, message: { content: [{ type: 'tool_use', id: 't', name: 'Read' }] } },
    { type: 'user', uuid: 'result', _pos: 3100, message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } },
  ]
  act(() => { for (const fn of bridge.listeners) fn(TAB, { beforePos: 4000, records }) })
  drawAll(4000)
  expect(drawnRows.filter((uuid) => uuid.startsWith('5000-'))).toHaveLength(0)
})

it('does not show what the chat left with /rewind, also when that happens later', () => {
  const shown = () => pageAt(5000).querySelectorAll('[data-row-key]').length
  setSegmentIndex(TAB, { boundaries: [], counts: [1], left: [[4000, 4050]] })
  read(5000, 4000)
  drawAll(5000)
  expect(shown()).toBe(ROWS - 50)
  act(() => setSegmentIndex(TAB, { boundaries: [], counts: [1], left: [[4000, 4150]] }))
  drawAll(5000)
  expect(shown()).toBe(ROWS - 150)
})

it('stands as far from the page below while it is drawn as when it has its height', () => {
  read(5000, 4000)
  drawAll(5000)
  // Rows of 100 px with a margin of 12; the page that is drawn holds the last one inside.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === pageAt(5000)) return { top: 112, bottom: 500 } as DOMRect
    return { top: 0, bottom: this.dataset.rowKey ? 88 : 100 } as DOMRect
  })
  read(4000, 3000)
  const rows = pageAt(4000).firstElementChild as HTMLElement
  expect(rows.style.marginBottom).toBe('-12px')
  drawAll(4000)
  expect(rows.style.marginBottom).toBe('')
})

it('sizes the next portion by the time the last one took', () => {
  expect(nextPortion(8, 32)).toBe(2)
  expect(nextPortion(8, 1)).toBe(16)
  expect(nextPortion(1, 500), 'a slow row still moves the page on').toBe(1)
})

it('names a theme colour without reading computed styles', () => {
  const read = vi.spyOn(window, 'getComputedStyle')
  expect(getAgentColor('Session')).toMatch(/^var\(--[a-z0-9-]+, #[0-9a-f]{6}\)$/)
  expect(read).not.toHaveBeenCalled()
})
