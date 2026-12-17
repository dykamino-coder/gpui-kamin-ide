import { afterEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ refs: [] as Array<{ current: unknown }>, deps: [] as Array<unknown[] | undefined>,
  effects: [] as Array<() => unknown>, slot: 0, fx: 0 }))
vi.mock('preact/hooks', () => {
  const effect = (fn: () => unknown, deps?: unknown[]) => {
    const i = h.fx++, old = h.deps[i]
    if (i in h.deps && deps && old && deps.every((d, n) => Object.is(d, old[n]))) return
    h.deps[i] = deps; h.effects.push(fn)
  }
  return { useRef: (current: unknown) => (h.refs[h.slot++] ??= { current }), useEffect: effect, useLayoutEffect: effect }
})
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 'prepend' } }))
vi.mock('../../signals/ui', () => ({ chatAtBottom: { value: true } }))
vi.mock('../../signals/scroll-memory', () => ({ tabScrollMemory: new Map(), rememberScroll() {} }))
import { useChatScrollPin } from './useChatScrollPin'
import { captureAnchor } from './scroll-anchor'

afterEach(() => { h.refs = []; h.deps = []; vi.unstubAllGlobals() })

function fixture() {
  const frames: Array<() => void> = [], listeners = new Map<string, () => void>()
  vi.stubGlobal('window', {})
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn))
  let first = 0, top = 0
  const host = {
    get scrollHeight() { return (100 - first) * 40 }, clientHeight: 300,
    get scrollTop() { return top }, set scrollTop(n: number) { top = Math.max(0, Math.min(n, this.scrollHeight - 300)) },
    getBoundingClientRect: () => ({ top: 0, bottom: 300 }),
    addEventListener: (name: string, fn: () => void) => listeners.set(name, fn), removeEventListener() {},
  }
  const container = { closest: () => host, querySelectorAll: () => Array.from({ length: 100 - first }, (_, n) => ({
    getAttribute: () => `row-${first + n}`, getBoundingClientRect: () => ({ top: n * 40 - top, bottom: (n + 1) * 40 - top }),
  })) }
  return { host, container, listeners,
    render(start = first) {
      first = start; h.slot = 0; h.fx = 0; h.effects = []
      const hook = useChatScrollPin('prepend', Array.from({ length: 100 - first }, (_, n) => first + n))
      hook.containerRef.current = container as unknown as HTMLDivElement
      for (const fn of h.effects) fn()
    },
    flush() { for (let i = 0; i < 30 && frames.length; i++) frames.shift()!() },
  }
}

it('settles late initial measurements inside ResizeObserver before paint', () => {
  let resize!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: () => void) { resize = fn }
    observe() {} disconnect() {}
  })
  const f = fixture(); f.render(80); f.flush()
  Object.defineProperty(f.host, 'scrollHeight', { value: 1100 })
  resize()
  expect(f.host.scrollTop).toBe(800)
})

it('lands at the bottom before the first animation frame', () => {
  const f = fixture(); f.render(80)
  expect(f.host.scrollTop).toBe(500)
})

it('prepended history preserves the bottom visible row before paint', () => {
  const f = fixture(); f.render(50); f.flush()
  f.host.scrollTop = 210; f.listeners.get('scroll')!()
  const before = captureAnchor(f.host, f.container)
  expect(before).toEqual({ key: 'row-62', offset: 270 })
  f.render(0)
  expect(captureAnchor(f.host, f.container)).toEqual(before)
  expect(f.host.scrollTop).toBe(2210)
})
