import { afterEach, expect, it, vi } from 'vitest'
import { PromptFooter, PROMPT_QUIET_MS } from './prompt-footer'
import type { InputSurface, TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'

function fixture(changed = vi.fn()) {
  let listener: (facts: InputSurface) => void = () => {}
  const screen = {
    current: { kind: 'unknown', revision: 0, panel: 0, returned: 0 } as InputSurface,
    subscribe: (next: typeof listener) => {
      listener = next
      return () => {
        listener = () => {}
      }
    },
  }
  const redraw = vi.fn()
  const footer = new PromptFooter({
    grammar: claudeInputGrammar,
    screen: screen as unknown as TerminalInputScreen,
    changed,
    redraw,
  })
  const publish = (kind: InputSurface['kind']) => {
    screen.current = { ...screen.current, kind, complete: kind !== 'unknown', revision: screen.current.revision + 1 }
    listener(screen.current)
  }
  return { footer, publish, changed, redraw }
}
afterEach(() => vi.useRealTimers())

it('notifies once when a freshly rendered composer settles, then has no idle timer', async () => {
  vi.useFakeTimers({ now: 1000 })
  const f = fixture()
  try {
    f.publish('composer')
    expect(f.footer.ready(0)).toBe(false)
    await vi.advanceTimersByTimeAsync(299)
    expect(f.changed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(f.changed).toHaveBeenCalledOnce()
    expect(f.footer.ready(0)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    f.footer.dispose()
  }
})

it('retains the admission wakeup when the timer fires before the wall-clock deadline', async () => {
  vi.useFakeTimers({ now: 1000 })
  const f = fixture()
  try {
    f.publish('composer')
    // Timer scheduling and Date.now can disagree by a clock tick.
    vi.setSystemTime(999)
    await vi.advanceTimersByTimeAsync(300)
    expect(f.footer.ready(0)).toBe(false)
    expect(f.changed).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.changed).toHaveBeenCalledOnce()
    expect(f.footer.ready(0)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    f.footer.dispose()
  }
})

it.each(['unknown', 'panel'] as const)(
  'publishes lost ownership on a %s frame and cancels pending admission',
  async (kind) => {
    vi.useFakeTimers({ now: 1000 })
    const f = fixture()
    f.publish('composer')
    f.publish(kind)
    expect(f.changed).toHaveBeenCalledOnce()
    expect(f.footer.ready(0)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(300)
    expect(f.changed).toHaveBeenCalledOnce()
    expect(f.footer.ready(0)).toBe(false)
    f.publish('composer')
    f.footer.dispose()
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('wakes a pending repaint at its quiet deadline and stops when nobody waits again', async () => {
  vi.useFakeTimers({ now: 1000 })
  const f = fixture()
  try {
    expect(f.footer.wait(Date.now())).toBeDefined()
    await vi.advanceTimersByTimeAsync(PROMPT_QUIET_MS)
    expect(f.changed).toHaveBeenCalledOnce()
    expect(f.redraw).not.toHaveBeenCalled()
    f.footer.wait(1000)
    expect(f.redraw).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2 * PROMPT_QUIET_MS)
    expect(f.changed).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    f.footer.dispose()
  }
})
