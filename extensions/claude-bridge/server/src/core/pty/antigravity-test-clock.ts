import { afterEach, expect, vi } from 'vitest'

const pending = new Map<NodeJS.Timeout, () => void>()
let restore: (() => void) | undefined

afterEach(() => {
  restore?.()
  restore = undefined
  pending.clear()
})
export function controlStartupDeadlines() {
  if (restore) throw new Error('Startup deadlines are already controlled')
  const schedule = globalThis.setTimeout
  const cancel = globalThis.clearTimeout
  // Keep real PTY, relay, polling and cleanup timers running. Only the driver's
  // startup waits are advanced after the fake CLI acknowledges the tested phase.
  // The source check prevents intercepting another module's abort/gone callback.
  const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    fn: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    const source = new Error().stack ?? ''
    const startup =
      typeof fn === 'function' &&
      ((fn.name === 'abort' && source.includes('mcp-tools-listed.ts')) ||
        (source.includes('antigravity-launch.ts') &&
          (fn.name === 'gone' ||
            fn.toString().includes('refuseStart("start")') ||
            fn.toString().includes("refuseStart('start')"))))
    if (!startup) return schedule(fn, ms, ...args)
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
  }) as typeof setTimeout)
  const cancellations = vi.spyOn(globalThis, 'clearTimeout').mockImplementation((timer) => {
    if (!pending.delete(timer as NodeJS.Timeout)) cancel(timer)
  })
  restore = () => {
    timers.mockRestore()
    cancellations.mockRestore()
  }
}
export const pendingStartupDeadlines = () => pending.size
export function expireStartupDeadlines() {
  for (const expire of [...pending.values()]) expire()
}
export async function waitForStartupDeadline() {
  await expect.poll(pendingStartupDeadlines, { timeout: 15_000 }).toBeGreaterThan(0)
}
