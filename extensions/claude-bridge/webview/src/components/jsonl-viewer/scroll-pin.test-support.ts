// useChatScrollPin called as a plain function over a made-up panel. A second call
// is a re-render: refs keep their slot, and an effect runs again only when its
// dependencies changed. Import this before the hook's own modules.
import { afterEach, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  effects: [] as Array<() => unknown>,
  refs: [] as Array<{ current: unknown }>,
  deps: [] as Array<unknown[] | undefined>,
  slot: 0,
  fx: 0,
  memory: new Map<string, unknown>(),
}))
export { harness }
vi.mock('preact/hooks', () => {
  const useEffect = (effect: () => unknown, deps?: unknown[]) => {
    const i = harness.fx++, old = harness.deps[i]
    if (i in harness.deps && deps && old && deps.every((d, n) => Object.is(d, old[n]))) return
    harness.deps[i] = deps
    harness.effects.push(effect)
  }
  return {
    useRef: (current: unknown) => (harness.refs[harness.slot++] ??= { current }),
    useEffect,
    useLayoutEffect: useEffect,
  }
})
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 'tab' } }))
vi.mock('../../signals/ui', () => ({ chatAtBottom: { value: true } }))
vi.mock('../../signals/scroll-memory', () => ({
  tabScrollMemory: harness.memory,
  rememberScroll: (id: string, place: unknown) => harness.memory.set(id, place),
}))

import { chatAtBottom } from '../../signals/ui'
import { useChatScrollPin } from './useChatScrollPin'

/** One render of the hook over `host`; what its effects return. */
export function pin(host: unknown, ...args: Parameters<typeof useChatScrollPin>): unknown[] {
  harness.slot = 0
  harness.fx = 0
  harness.effects = []
  const hook = useChatScrollPin(...args)
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
  return harness.effects.map((effect) => effect())
}

/** Frames that are drawn when the test says so; each may ask for the next. */
export function heldFrames(): () => void {
  const frames: Array<() => void> = []
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    frames.push(callback)
    return frames.length
  })
  return () => { for (let n = 0; n < 20 && frames.length; n++) frames.shift()!() }
}

afterEach(() => {
  harness.effects = []
  harness.refs = []
  harness.deps = []
  harness.slot = 0
  harness.fx = 0
  harness.memory.clear()
  chatAtBottom.value = true
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
