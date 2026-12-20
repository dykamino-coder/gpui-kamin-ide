import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { watchSearch } from './search-progress'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))
vi.mock('node:fs/promises', () => ({ readFile: vi.fn() }))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it('forwards activity without forwarding output', () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() })
  const progress = vi.fn()
  watchSearch(child as unknown as ChildProcess, progress)
  child.stdout.emit('data', Buffer.from('private'))
  expect(progress.mock.calls).toEqual([[]])
})

it('samples silent Windows searches only and cancels the pending probe on exit', async () => {
  vi.useFakeTimers()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  const child = Object.assign(new EventEmitter(), { pid: 4321, stdout: new EventEmitter() })
  const progress = vi.fn()
  const exec = vi.mocked(execFile)
  const answer = (value: string) => {
    const [, args, opts, cb] = exec.mock.calls.at(-1)! as unknown as
      [string, string[], { signal: AbortSignal; windowsHide: boolean }, (err: null, value: string) => void]
    expect(opts.windowsHide).toBe(true)
    expect(args.at(-1)).toContain('ProcessId=4321')
    cb(null, value)
    return opts.signal
  }
  watchSearch(child as unknown as ChildProcess, progress)
  child.stdout.emit('data', Buffer.from('data'))
  await vi.advanceTimersByTimeAsync(25_000)
  expect(exec).not.toHaveBeenCalled()
  for (const value of ['100', '100', 'unavailable', '200']) {
    await vi.advanceTimersByTimeAsync(25_000)
    answer(value)
  }
  await vi.advanceTimersByTimeAsync(50_000)
  expect(exec).toHaveBeenCalledTimes(5)
  expect(progress).toHaveBeenCalledTimes(2)
  child.emit('exit')
  expect(answer('300').aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(25_000)
  expect(progress).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('samples only advancing reads on Linux and releases the poller on exit', async () => {
  vi.useFakeTimers()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  const child = Object.assign(new EventEmitter(), { pid: 1234 })
  const progress = vi.fn()
  vi.mocked(readFile).mockResolvedValueOnce('rchar: 22\n').mockResolvedValueOnce('rchar: 22\n')
    .mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce('rchar: 500\n')
  watchSearch(child as unknown as ChildProcess, progress)
  await vi.advanceTimersByTimeAsync(75_000)
  expect(progress).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(25_000)
  expect(progress).toHaveBeenCalledOnce()
  child.emit('exit')
  expect(vi.getTimerCount()).toBe(0)
})
