import { afterEach, expect, it, vi } from 'vitest'

import { harness, heldFrames, pin } from './scroll-pin.test-support'
import { useChatScrollPin } from './useChatScrollPin'
import { chatAtBottom } from '../../signals/ui'

let observe = () => {}
let scroll = () => {}
let on: Record<string, (e?: any) => void> = {}
afterEach(() => { on = {} })
const WINDOW = { addEventListener() {}, removeEventListener() {} }
function listen(name: string, callback: (e?: any) => void): void {
  on[name] = callback
  if (name === 'scroll') scroll = callback
}

function watchMutations(): void {
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { observe = callback }
    observe() {}
    disconnect() {}
  })
}
/** A chat of 2000 px in a view of 500, open at its end. */
function openAtEnd() {
  const flush = heldFrames()
  vi.stubGlobal('window', WINDOW)
  watchMutations()
  let top = 1500
  const host = {
    getBoundingClientRect: () => ({ top: 0 }),
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(1500, Math.max(0, value)) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen,
    removeEventListener() {},
  }
  pin(host, 'tab', [1])
  flush()
  return { host, flush }
}

it.each([false, true])('measures only visible rows before the first frame (pending receipt: %s)', (pending) => {
  vi.stubGlobal('window', WINDOW)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  const height = vi.fn(() => 900)
  const host = {
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTop: 0, get scrollHeight() { return height() }, clientHeight: 500,
    addEventListener: listen, removeEventListener() {},
  }
  const hook = useChatScrollPin('tab', [])
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => pending ? [{ getBoundingClientRect: () => ({ top: 0, bottom: 900 }) }] : [] } as unknown as HTMLDivElement
  for (const effect of harness.effects) effect()
  expect(height.mock.calls.length > 0).toBe(pending)
  expect(host.scrollTop).toBe(pending ? 400 : 0)
})

it('asks for an older page when a late fold leaves no scroll range', () => {
  const frames: Array<() => void> = []
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb))
  vi.stubGlobal('window', WINDOW)
  const host = {
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTop: 0, scrollHeight: 832, clientHeight: 832,
    addEventListener: listen, removeEventListener() {},
  }
  const load = vi.fn()
  pin(host, 'tab', [1], load)
  while (frames.length) frames.shift()!()
  host.scrollTop = 0
  on.wheel!({ deltaY: 2 })
  expect(load).not.toHaveBeenCalled()
  on.wheel!({ deltaY: -20 })
  expect(load).toHaveBeenCalledWith(true)
  on.keydown!({ key: 'PageUp' })
  expect(load).toHaveBeenCalledTimes(2)
  host.clientHeight = 0
  on.wheel!({ deltaY: -20 })
  expect(load).toHaveBeenCalledTimes(2)
})

it('releases the pin on the first upward scroll after a no-op bottom snap', () => {
  const { host, flush } = openAtEnd()
  // A new streaming row shifts the browser anchor before the queued snap.
  // The resulting gap exceeds the bottom band without any reader input.
  observe()
  host.scrollTop = 1412
  scroll()
  flush()
  expect(host.scrollTop).toBe(1500)
  expect(chatAtBottom.value).toBe(true)
  // Already at bottom: the browser emits NO scroll event for these snaps.
  observe(); flush()
  host.scrollTop = 1050
  scroll()
  expect(chatAtBottom.value).toBe(false)
  // A late streamed block or widget mutation must leave the reader in place.
  observe(); flush()
  expect(host.scrollTop).toBe(1050)
  host.scrollTop = 1500; scroll()
  expect(chatAtBottom.value).toBe(true)
})

it('follows the shrinking viewport on attachment drop only while pinned', () => {
  const frames: Array<() => void> = []
  const flush = () => { while (frames.length) frames.shift()!() }
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb))
  vi.stubGlobal('window', WINDOW)
  const observe = vi.fn()
  const disconnect = vi.fn()
  let resize!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe = observe
    disconnect = disconnect
  })
  let top = 1500
  const host = {
    getBoundingClientRect: () => ({ top: 0 }),
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(this.scrollHeight - this.clientHeight, value) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen, removeEventListener() {},
  }
  const cleanup = pin(host, 'tab', [1])
  flush()
  expect(observe).toHaveBeenCalledWith(host)
  host.clientHeight -= 69
  resize(); flush()
  expect(top).toBe(1569)
  on.wheel!({ deltaY: -20 })
  host.scrollTop -= 20
  scroll()
  host.clientHeight -= 69
  resize(); flush()
  expect(top).toBe(1549)
  for (const close of cleanup) if (typeof close === 'function') close()
  expect(disconnect).toHaveBeenCalledOnce()
})

it('preserves the browser anchor when prepended content has estimated offscreen heights', () => {
  const flush = heldFrames()
  vi.stubGlobal('window', WINDOW)
  watchMutations()
  const host = {
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTop: 900, scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen,
    removeEventListener() {},
  }
  const loadOlder = vi.fn()
  pin(host, 'tab', [1], loadOlder)
  flush()
  host.scrollTop = 1200; scroll()
  host.scrollTop = 250; scroll()
  expect(loadOlder).toHaveBeenCalledOnce()
  // Chromium already preserved the visible row. Total scrollHeight also
  // includes estimates that change as content-visibility lays out new rows.
  host.scrollHeight = 4000
  host.scrollTop = 1900
  observe()
  expect(host.scrollTop).toBe(1900)
})

it('BR-16: a 30px wheel scroll-up inside the bottom band stays put while text streams in', () => {
  const { host, flush } = openAtEnd()
  // Layout jitter: a few px up with no input keeps following the bottom.
  host.scrollTop = 1496; scroll()
  expect(chatAtBottom.value).toBe(true)
  observe(); flush()
  expect(host.scrollTop).toBe(1500)
  // The reader wheels up 30px while a snap is pending, still inside the band.
  observe()
  on.wheel!({ deltaY: -30 })
  host.scrollTop = 1470; scroll()
  expect(chatAtBottom.value).toBe(false)
  // The next streamed word must not snap them back down.
  observe(); flush()
  expect(host.scrollTop).toBe(1470)
  // A scroll event with no movement keeps the reader where they are.
  scroll()
  expect(chatAtBottom.value).toBe(false)
  // Wheeling back down into the band re-arms following.
  on.wheel!({ deltaY: 20 })
  host.scrollTop = 1490; scroll()
  expect(chatAtBottom.value).toBe(true)
  observe(); flush()
  expect(host.scrollTop).toBe(1500)
})

it('BR-16: PageUp and a scrollbar drag are the reader scrolling up too', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('window', WINDOW)
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
  let top = 1500
  const host: any = {
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(1500, Math.max(0, value)) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen,
    removeEventListener() {},
  }
  pin(host, 'tab', [1])
  scroll() // lands at the bottom
  on.keydown!({ key: 'PageUp', shiftKey: false })
  host.scrollTop = 1450; scroll()
  expect(chatAtBottom.value).toBe(false)
  host.scrollTop = 1500; scroll()
  expect(chatAtBottom.value).toBe(true)
  on.pointerdown!({ target: host })
  host.scrollTop = 1460; scroll()
  expect(chatAtBottom.value).toBe(false)
})
