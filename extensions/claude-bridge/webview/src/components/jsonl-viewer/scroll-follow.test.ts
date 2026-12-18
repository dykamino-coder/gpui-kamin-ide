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
vi.mock('../../signals/ui', () => ({ chatAtBottom: { value: true } }))
vi.mock('../../signals/scroll-memory', () => ({ tabScrollMemory: new Map(), rememberScroll() {} }))
import { useChatScrollPin } from './useChatScrollPin'

afterEach(() => { h.refs = []; h.deps = []; vi.unstubAllGlobals(); vi.restoreAllMocks() })

function fixture(reduced = false) {
  let count = 20, top = 0, now = 0, next = 0
  const frames = new Map<number, FrameRequestCallback>(), listeners = new Map<string, (e?: unknown) => void>()
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++next, fn); return next })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const host = {
    get scrollHeight() { return count * 40 }, clientHeight: 300,
    get scrollTop() { return top }, set scrollTop(n: number) { top = Math.max(0, Math.min(n, this.scrollHeight - 300)) },
    addEventListener: (name: string, fn: (e?: unknown) => void) => listeners.set(name, fn), removeEventListener() {},
  }
  return { host, listeners, frames,
    render(n = count) {
      count = n; h.slot = 0; h.fx = 0; h.effects = []
      const hook = useChatScrollPin('follow', Array.from({ length: n }, (_, i) => i))
      hook.containerRef.current = { closest: () => host } as unknown as HTMLDivElement
      for (const fn of h.effects) fn()
    },
    tick(ms: number) { now = ms; const work = [...frames.values()]; frames.clear(); for (const fn of work) fn(now) },
  }
}

it('animates a new message from the pinned position and completes within 180ms', () => {
  const f = fixture(); f.render(); f.tick(0)
  expect(f.host.scrollTop).toBe(500)
  f.render(25); expect(f.host.scrollTop).toBe(500)
  f.tick(90); expect(f.host.scrollTop).toBeGreaterThan(600); expect(f.host.scrollTop).toBeLessThan(700)
  f.tick(180); expect(f.host.scrollTop).toBe(700)
})

it('does not pull a reader up the history; reduced motion follows immediately', () => {
  const f = fixture(); f.render(); f.tick(0)
  f.listeners.get('wheel')!({ deltaY: -1 }); f.host.scrollTop = 200; f.listeners.get('scroll')!()
  f.render(25); f.tick(200); expect(f.host.scrollTop).toBe(200)
})

it('uses immediate positioning when reduced motion is preferred', () => {
  const f = fixture(true); f.render(); f.tick(0); f.render(25)
  expect(f.host.scrollTop).toBe(700)
})
