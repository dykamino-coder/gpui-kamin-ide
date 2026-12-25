import fs from 'fs'
import fsp from 'fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { JsonlWatcher } from './jsonl-watcher'
import { partsOf } from './jsonl-watcher.test-support'
import { fileActivityCounts } from '../utils/file-activity'

vi.mock('../engine/transcript-digest', () => ({ noteAppended: vi.fn() }))

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}
let watcher: JsonlWatcher
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(fsp, 'stat').mockResolvedValue({ size: 0, isDirectory: () => true } as fs.Stats)
  vi.spyOn(fs, 'watch').mockImplementation(() => ({ close: vi.fn(), on: vi.fn() }) as unknown as fs.FSWatcher)
  watcher = new JsonlWatcher(Date.now(), () => true, vi.fn())
})
afterEach(() => {
  watcher.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each(['before response', 'after response'])('serializes main discovery and stops all timers %s', async (stopAt) => {
  const gate = deferred<fs.Stats>()
  const lstat = vi.spyOn(fsp, 'lstat').mockImplementation(() => gate.promise)
  watcher.start('/fixture/main.jsonl')
  watcher.start('/fixture/main.jsonl')
  await vi.advanceTimersByTimeAsync(3000)
  expect(lstat).toHaveBeenCalledOnce()
  if (stopAt === 'before response') watcher.stop()
  gate.resolve({ isFile: () => true } as fs.Stats)
  await flush()
  watcher.stop()
  watcher.start('/fixture/main.jsonl')
  expect(vi.getTimerCount()).toBe(0)
  expect(fileActivityCounts().readers).toBe(0)
  for (const result of vi.mocked(fs.watch).mock.results) expect(result.value.close).toHaveBeenCalledOnce()
})

it.each(['stop', 'replace poller'])('cancels a queued main filesystem debounce on %s', async (action) => {
  Object.assign(partsOf(watcher).at, { filePath: '/fixture/main.jsonl' })
  const { tail } = partsOf(watcher)
  tail.start()
  await flush()
  const callback = (vi.mocked(fs.watch).mock.calls[0] as unknown as [unknown, unknown, (event: string) => void])[2]
  callback('change')
  expect(vi.getTimerCount()).toBe(2)
  if (action === 'replace poller') {
    tail.start()
    expect(vi.getTimerCount()).toBe(1)
  }
  watcher.stop()
  // Even a queued callback from a closed native watcher must stay inert.
  callback('change')
  expect(vi.getTimerCount()).toBe(0)
  expect(fileActivityCounts().readers).toBe(0)
  await vi.advanceTimersByTimeAsync(20000)
  expect(vi.getTimerCount()).toBe(0)
})
