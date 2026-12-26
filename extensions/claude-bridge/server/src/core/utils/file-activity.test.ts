import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { watchActivity, fileActivityCounts } from './file-activity'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([1, 5, 20])('bounds lost-event insurance to one asynchronous reader per tick with %i readers', async (n) => {
  vi.useFakeTimers()
  const stat = vi.spyOn(fs.promises, 'stat').mockResolvedValue({
    isDirectory: () => true,
    dev: 1,
    ino: 1,
    birthtimeMs: 1,
  } as fs.Stats)
  vi.spyOn(fs, 'watch').mockImplementation(() => {
    const watcher = new EventEmitter() as fs.FSWatcher
    watcher.close = vi.fn()
    return watcher
  })
  const sync = vi.spyOn(fs, 'statSync')
  const checks = Array.from({ length: n }, () => vi.fn(async () => {}))
  const watches = checks.map((check, i) => watchActivity(`/idle-${i}`, () => {}, check))
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(checks.map((check) => check.mock.calls.length)).toEqual(Array(n).fill(1))
    checks.forEach((check) => check.mockClear())
    stat.mockClear()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(checks.reduce((sum, check) => sum + check.mock.calls.length, 0)).toBe(1)
    expect(stat).toHaveBeenCalledTimes(1)
    expect(sync).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync((n - 1) * 10_000)
    expect(checks.map((check) => check.mock.calls.length)).toEqual(Array(n).fill(1))
  } finally {
    watches.forEach((watch) => watch.close())
  }
  expect(fileActivityCounts().reconciliationTimers).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('checks changes missed while recovering an errored watcher without a safety tick', async () => {
  vi.useFakeTimers()
  vi.spyOn(fs.promises, 'stat').mockResolvedValue({
    isDirectory: () => true,
    dev: 1,
    ino: 1,
    birthtimeMs: 1,
  } as fs.Stats)
  const watchers: fs.FSWatcher[] = []
  vi.spyOn(fs, 'watch').mockImplementation(() => {
    const watcher = new EventEmitter() as fs.FSWatcher
    watcher.close = vi.fn()
    watchers.push(watcher)
    return watcher
  })
  const changed = vi.fn()
  const watch = watchActivity('/watcher-recovery', changed, async () => {})
  try {
    await vi.advanceTimersByTimeAsync(0)
    watchers[0]!.emit('error', new Error('synthetic watcher loss'))
    await vi.advanceTimersByTimeAsync(0)
    expect(watchers).toHaveLength(2)
    expect(changed).toHaveBeenCalledOnce()
    watchers[0]!.emit('error', new Error('stale watcher'))
    await vi.advanceTimersByTimeAsync(0)
    expect(changed).toHaveBeenCalledOnce()
  } finally {
    watch.close()
  }
  expect(vi.getTimerCount()).toBe(0)
})
