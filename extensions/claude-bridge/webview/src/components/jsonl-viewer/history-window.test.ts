// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { h, render } from 'preact'
import { useRef } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { mountedRows, useHistoryWindow, windowEnd } from './history-window'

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
