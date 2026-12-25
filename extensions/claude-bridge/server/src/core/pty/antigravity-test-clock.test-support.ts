import { afterEach, expect, vi } from 'vitest'

const pending = new Map<NodeJS.Timeout, () => void>()
let restore: (() => void) | undefined
let controlled = false

// Intercept the original deadline callback, before timer accounting wraps it.
vi.mock('../utils/registered-timers', async (original) => {
  const actual = await original<typeof import('../utils/registered-timers')>()
  return {
    ...actual,
    registeredTimers(kind: string) {
      const timers = actual.registeredTimers(kind)
      return {
        ...timers,
        setTimeout(fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) {
          const startup =
            controlled &&
            ((kind === 'core.pty.mcp-tools-listed' && fn.name === 'abort') ||
              (kind === 'core.pty.antigravity-screen-text' && fn.name === 'gone') ||
              (kind === 'core.pty.antigravity-start-guard' && /refuse\(['"]start['"]\)/.test(fn.toString())))
          if (!startup) return timers.setTimeout(fn, ms, ...args)
          const timer = {
            unref() {
              return this
            },
          } as NodeJS.Timeout
          pending.set(timer, () => {
            pending.delete(timer)
            fn(...args)
          })
          return timer
        },
        clearTimeout(timer: ReturnType<typeof setTimeout> | undefined) {
          if (!pending.delete(timer!)) timers.clearTimeout(timer)
        },
      }
    },
  }
})

afterEach(() => {
  restore?.()
  restore = undefined
  pending.clear()
})
export function controlStartupDeadlines() {
  if (restore) throw new Error('Startup deadlines are already controlled')
  controlled = true
  restore = () => {
    controlled = false
  }
}
export const pendingStartupDeadlines = () => pending.size
export function expireStartupDeadlines() {
  for (const expire of [...pending.values()]) expire()
}
export async function waitForStartupDeadline() {
  await expect.poll(pendingStartupDeadlines, { timeout: 15_000 }).toBeGreaterThan(0)
}
