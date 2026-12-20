// A command that settled on its deadline leaves no timer behind when its
// process reports the exit afterwards. Synthetic child process, logical time.
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
// Imported at collection: the module graph's load time is not the test's.
import { runBoundedCommand } from './antigravity-catalog'

const child = vi.hoisted(() => ({ current: null as null | EventEmitter }))
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: () => {
    const fake = Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null,
      kill: vi.fn(),
      stdout: { destroy: vi.fn() },
      stderr: { destroy: vi.fn() },
    })
    child.current = fake
    return fake
  },
}))

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('leaves no pipe-closing timer when the exit arrives after the deadline settled the command', async () => {
  vi.useFakeTimers()
  const limits = { limitMs: 100, killGraceMs: 10, closeGraceMs: 10 }
  const outcome = runBoundedCommand('agy', [], {}, limits).catch((error: Error) => error.message)
  vi.advanceTimersByTime(limits.limitMs + limits.killGraceMs + limits.closeGraceMs)
  expect(await outcome).toContain('did not finish')
  expect(vi.getTimerCount()).toBe(0)
  child.current!.emit('exit', null, 'SIGKILL')
  expect(vi.getTimerCount()).toBe(0)
})
