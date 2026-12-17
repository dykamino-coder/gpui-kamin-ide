import { afterEach, expect, it, vi } from 'vitest'

// A second call of the hook is a re-render: refs keep their slot, and an effect
// runs again only when its dependencies changed.
const harness = vi.hoisted(() => ({
  effects: [] as Array<() => unknown>,
  refs: [] as Array<{ current: unknown }>,
  deps: [] as Array<unknown[] | undefined>,
  slot: 0,
  fx: 0,
  memory: new Map<string, unknown>(),
}))
vi.mock('preact/hooks', () => { const hooks = {
  useRef: (current: unknown) => (harness.refs[harness.slot++] ??= { current }),
  useEffect: (effect: () => unknown, deps?: unknown[]) => {
    const i = harness.fx++,
      old = harness.deps[i]
    if (i in harness.deps && deps && old && deps.every((d, n) => Object.is(d, old[n]))) return
    harness.deps[i] = deps
    harness.effects.push(effect)
  },
}; return { ...hooks, useLayoutEffect: hooks.useEffect } })
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 'tab' } }))
vi.mock('../../signals/ui', () => ({ chatAtBottom: { value: true } }))
vi.mock('../../signals/scroll-memory', () => ({
  tabScrollMemory: harness.memory,
  rememberScroll: (id: string, value: unknown) => harness.memory.set(id, value),
}))
import { useChatScrollPin } from './useChatScrollPin'
import { chatAtBottom } from '../../signals/ui'

afterEach(() => {
  harness.effects = []
  harness.refs = []
  harness.deps = []
  harness.memory.clear()
  vi.unstubAllGlobals()
})

// Live 1.0.167 (W21): the chat document is new after every chat switch, so it
// mounts before the chat's rows replay. Restoring at mount met an empty chat,
// landed "at the bottom" and pinned there; the rows then pulled the reader to
// the end instead of the place they left.
it('a fresh document restores the reading place once the chat rows arrive', () => {
  const frames: Array<() => void> = []
  const flush = () => {
    for (let n = 0; n < 20 && frames.length; n++) frames.shift()!()
  }
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    frames.push(callback)
    return frames.length
  })
  vi.stubGlobal('window', {})
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  harness.memory.set('tab', { scrollTop: 900, atBottom: false, anchor: null })
  let top = 0
  const host = {
    get scrollTop() {
      return top
    },
    set scrollTop(value: number) {
      top = Math.min(this.scrollHeight - this.clientHeight, Math.max(0, value))
    },
    scrollHeight: 500,
    clientHeight: 500,
    addEventListener() {},
    removeEventListener() {},
  }
  const render = (entries: number[]) => {
    harness.slot = 0
    harness.fx = 0
    harness.effects = []
    const hook = useChatScrollPin('tab', entries)
    hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
    for (const effect of harness.effects) effect()
    flush()
  }
  render([])
  host.scrollHeight = 2000
  render([1, 2, 3])
  expect(host.scrollTop).toBe(900)
  expect(chatAtBottom.value).toBe(false)
})
