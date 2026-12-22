// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { activeTabId } from '../../signals/tabs'
import { tabScrollMemory } from '../../signals/scroll-memory'
import { createScrollMotion } from './scroll-motion'
import { useChatScrollPin } from './useChatScrollPin'

const FRAME = 1000 / 60
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); activeTabId.value = null; tabScrollMemory.clear() })

/** A panel 300 px high over `height` px of rows, and a clock of its own. */
function screen(reduced = false) {
  let now = 0, id = 0, top = 0
  const frames = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++id, fn); return id })
  vi.stubGlobal('cancelAnimationFrame', (n: number) => frames.delete(n))
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const el = {
    scrollHeight: 1000, clientHeight: 300, writes: 0,
    get scrollTop() { return top },
    set scrollTop(value: number) { this.writes++; top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)) },
  }
  return { el, frames, tick(count = 1) {
    for (let i = 0; i < count; i++) {
      now += FRAME
      const due = [...frames.values()]
      frames.clear()
      for (const fn of due) fn(now)
    }
  } }
}

it('eases a short step to the end and stops there', () => {
  const s = screen()
  s.el.scrollTop = 600
  const motion = createScrollMotion(() => {})
  motion.follow(s.el)
  expect(s.el.scrollTop).toBe(600)
  const path: number[] = []
  while (motion.moving) { s.tick(); path.push(s.el.scrollTop) }
  expect(path.at(-1)).toBe(700)
  expect(path.length).toBeGreaterThan(4)
  expect(path.length * FRAME).toBeLessThan(300)
  expect(path.every((top, i) => i === 0 || top > path[i - 1]!)).toBe(true)
  expect(s.frames.size).toBe(0)
})

it('keeps moving with one frame at a time while the feed grows on every frame', () => {
  const s = screen()
  s.el.scrollTop = 700
  const motion = createScrollMotion(() => {})
  for (let i = 0; i < 60; i++) {
    s.el.scrollHeight += 5
    motion.follow(s.el); motion.follow(s.el)
    expect(s.frames.size).toBe(1)
    s.tick()
  }
  expect(s.el.scrollHeight - 300 - s.el.scrollTop).toBeLessThan(20)
})

it('lands at once over more than a panel, on request and for reduced motion', () => {
  for (const [from, immediate, reduced] of [[100, false, false], [600, true, false], [600, false, true]] as const) {
    const s = screen(reduced)
    s.el.scrollTop = from
    createScrollMotion(() => {}).follow(s.el, immediate)
    expect(s.el.scrollTop).toBe(700)
    expect(s.frames.size).toBe(0)
    vi.unstubAllGlobals()
  }
})

function chat(reduced = false) {
  const s = screen(reduced)
  activeTabId.value = 'tab'
  const listeners = new Map<string, (event?: unknown) => void>()
  let grow = () => {}
  vi.stubGlobal('MutationObserver', class { constructor(fn: () => void) { grow = fn } observe() {} disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const host = Object.assign(s.el, {
    addEventListener: (name: string, fn: (event?: unknown) => void) => listeners.set(name, fn), removeEventListener() {},
  })
  const root = document.createElement('div')
  function Chat({ rows, view }: { rows: number[]; view: string }) {
    const { containerRef } = useChatScrollPin('tab', rows, undefined, view)
    containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
    return null
  }
  const show = (rows: number[], view = '') => act(() => render(<Chat rows={rows} view={view} />, root))
  show([1])
  s.tick(6)
  return { ...s, listeners, show, grow: () => grow(), close: () => act(() => render(null, root)) }
}

it('a new row slides in; the first screen and another segment land at once', () => {
  const c = chat()
  expect(c.el.scrollTop).toBe(700)
  c.el.scrollHeight = 1100
  c.show([1, 2])
  c.tick(2)
  expect(c.el.scrollTop).toBeGreaterThan(700)
  expect(c.el.scrollTop).toBeLessThan(800)
  c.tick(20)
  expect(c.el.scrollTop).toBe(800)
  c.el.scrollHeight = 1200
  c.show([3], 'other')
  c.tick()
  expect(c.el.scrollTop).toBe(900)
  c.close()
})

it("the reader's scroll up stops the motion at once and later rows do not pull them back", () => {
  const c = chat()
  c.el.scrollHeight = 1200
  c.grow(); c.tick(3)
  const at = c.el.scrollTop
  expect(at).toBeLessThan(900)
  c.listeners.get('wheel')!({ deltaY: -1 })
  c.el.scrollTop = at - 100
  c.listeners.get('scroll')!()
  c.tick(10)
  c.el.scrollHeight = 1400
  c.grow(); c.tick(10)
  expect(c.el.scrollTop).toBe(at - 100)
  c.close()
})

it("the browser's own shift during the motion does not release the end", () => {
  const c = chat()
  c.el.scrollHeight = 1200
  c.grow(); c.tick(3)
  c.el.scrollTop -= 150
  c.listeners.get('scroll')!()
  c.tick(30)
  expect(c.el.scrollTop).toBe(900)
  c.close()
})
