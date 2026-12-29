// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { h, render } from 'preact'
import { useRef } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import { mountedRows, useHistoryWindow, windowEnd } from './history-window'
import { captureAnchor, type ScrollReader } from './scroll-anchor'

it('bounds work on normal screens and scales the window on tall displays', () => {
  expect([0, 720, 1000, 2160, 5000].map(mountedRows)).toEqual([48, 48, 48, 81, 112])
})

it('keeps the reader inside the mounted range when the viewport resizes', () => {
  for (const height of [640, 1440, 2160, 4096]) {
    const limit = mountedRows(height)
    for (const cap of [100, 200, 500]) {
      for (let index = 500 - cap; index < 500; index++) {
        const end = windowEnd(500, cap, index, limit)
        expect(end).toBeGreaterThan(index)
        expect(end - Math.min(cap, limit)).toBeLessThanOrEqual(index)
        expect(end).toBeLessThanOrEqual(500)
      }
    }
  }
})

it('lands on actual rows at zero when a rebuilt viewport has no surviving anchor', () => {
  const host = document.createElement('div')
  host.className = 'chat-panel'
  const rows = Array.from({ length: 180 }, (_, index) => ({ type: 'user' as const, uuid: 'r' + index }))
  function Window({ archive }: { archive: boolean }) {
    const ref = useRef<HTMLDivElement>(null)
    const reader = useRef(null)
    const win = useHistoryWindow(ref, reader, 'test-zero', 'live', rows, 180, false)
    const start = Math.max(0, win.end - win.limit)
    return h('div', { ref }, [
      archive && h('div', { 'data-archive': true }),
      win.top(start) > 0 && h('div', { 'data-window-start': start }),
      h('div', { 'data-row-key': rows[start]!.uuid }),
    ])
  }
  try {
    act(() => render(h(Window, { archive: false }), host))
    expect(host.querySelector('[data-window-start]')).toBeNull()
    expect(host.querySelector('[data-row-key]')?.getAttribute('data-row-key')).toBe('r0')
    act(() => render(null, host))
    act(() => render(h(Window, { archive: true }), host))
    expect(host.querySelector('[data-window-start]')).not.toBeNull()
  } finally {
    act(() => render(null, host))
  }
})

it('writes the scroll position after older rows only when the row being read was drawn anew', () => {
  const host = document.createElement('div')
  host.className = 'chat-panel'
  let top = 500
  const write = vi.fn((value: number) => { top = value })
  Object.defineProperty(host, 'scrollTop', { get: () => top, set: write })
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
  const reader = { current: null as ScrollReader | null }
  let list!: HTMLDivElement
  let y = 40
  function Window({ older, redraw }: { older: number; redraw?: boolean }) {
    const ref = useRef<HTMLDivElement>(null)
    const rows = Array.from({ length: 20 + older }, (_, i) => ({ type: 'user' as const, uuid: 'r' + (i - older) }))
    useHistoryWindow(ref, reader, 'test-held', 'live', rows, rows.length, false)
    return h('div', { ref: (el: HTMLElement | null) => { ref.current = el as HTMLDivElement | null; if (el) list = el as HTMLDivElement } }, h('div', {
      key: redraw ? 'b' : 'a', 'data-row-key': 'r0',
      ref: (el: Element | null) => { if (el) el.getBoundingClientRect = () => ({ top: y, bottom: y + 90 }) as DOMRect },
    }))
  }
  try {
    act(() => render(h(Window, { older: 0 }), host))
    Object.defineProperty(host, 'clientHeight', { value: 600 })
    reader.current!(captureAnchor(host, list), false)
    y = 140
    act(() => render(h(Window, { older: 5 }), host))
    // The same row: the browser's anchoring moves it, and a wheel step goes on.
    expect(write).not.toHaveBeenCalled()
    y = 40
    frames.splice(0).forEach((run) => { run(0) })
    frames.splice(0).forEach((run) => { run(0) })
    expect(write).not.toHaveBeenCalled()
    y = 140
    act(() => render(h(Window, { older: 10, redraw: true }), host))
    expect(write).toHaveBeenCalledExactlyOnceWith(600)
  } finally {
    act(() => render(null, host))
    vi.unstubAllGlobals()
  }
})

describe('the window while the row being read is not a live one', () => {
  type Row = { type: 'user'; uuid: string }
  const some = (n: number, name: string): Row[] => Array.from({ length: n }, (_, i) => ({ type: 'user', uuid: name + i }))
  const host = document.createElement('div')
  host.className = 'chat-panel'
  Object.defineProperty(host, 'clientHeight', { value: 600 })
  const reader = { current: null as ScrollReader | null }
  let end = 0
  function Window({ rows }: { rows: Row[] }) {
    const ref = useRef<HTMLDivElement>(null)
    end = useHistoryWindow(ref, reader, 'test-not-live', 'live', rows, rows.length + 100, false).end
    return h('div', { ref })
  }
  const show = (rows: Row[]) => act(() => render(h(Window, { rows }), host))
  /** As useChatScrollPin records it: the place is saved, then the window hears of it. */
  const read = (key: string, index: number | null) => act(() => {
    const row = { getAttribute: () => key, getBoundingClientRect: () => ({ top: 0, bottom: 30 }) }
    const anchor = { key, offset: 0 }
    rememberScroll('test-not-live', { scrollTop: 500, atBottom: false, anchor })
    reader.current!({ anchor, row, index, historyEnd: null }, false)
  })
  afterEach(() => {
    act(() => render(null, host))
    tabScrollMemory.delete('test-not-live')
  })

  it('stays at the first live rows when the reader goes on into an archive page', () => {
    const rows = some(300, 'r')
    // The window came here with the saved place alone: no step was long enough to move it.
    rememberScroll('test-not-live', { scrollTop: 500, atBottom: false, anchor: { key: 'r0', offset: 0 } })
    show(rows)
    expect(end).toBe(32)
    read('archived', null)
    show([...rows])
    expect(end).toBe(32)
    // An answer goes on at the end meanwhile.
    show([...rows, ...some(200, 'new')])
    expect(end).toBe(32)
  })

  it('opens at the saved place again, not at the live row the reader last passed', () => {
    const rows = some(600, 'r')
    const Tabs = ({ tab }: { tab: string }) => {
      const ref = useRef<HTMLDivElement>(null)
      end = useHistoryWindow(ref, reader, tab, 'live', rows, 700, false).end
      return h('div', { ref })
    }
    const go = (tab: string) => act(() => render(h(Tabs, { tab }), host))
    go('test-not-live')
    read('r500', 500)
    expect(end).toBe(532)
    // He went on into the archive pages. On his return that part is among the held rows.
    read('r20', null)
    go('test-other')
    go('test-not-live')
    expect(end).toBe(52)
    // His row is a part of a longer fold now: the next one tells where he was.
    rememberScroll('test-not-live', { scrollTop: 500, atBottom: false, anchor: { key: 'steps-r299', offset: 0, below: [{ key: 'r300', offset: 40 }] } })
    go('test-other')
    go('test-not-live')
    expect(end).toBe(332)
  })

  it('stays around the reader when an older page changes the key of the row being read', () => {
    const rows = some(300, 'r')
    show(rows)
    read('r0', 0)
    expect(end).toBe(32)
    show([...some(8, 'older'), { type: 'user', uuid: 'r0-with-earlier-steps' }, ...rows.slice(1)])
    expect(end).toBe(40)
  })
})
