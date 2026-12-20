import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { JsonlWatcher } from './jsonl-watcher'

const watchers: JsonlWatcher[] = []

async function fixture() {
  vi.useFakeTimers()
  vi.spyOn(fs.promises, 'stat').mockResolvedValue({
    isDirectory: () => true,
    dev: 1,
    ino: 1,
    birthtimeMs: 1,
  } as fs.Stats)
  const sources: EventEmitter[] = []
  vi.spyOn(fs, 'watch').mockImplementation(((_path: string, _options: unknown, listener: fs.WatchListener<string>) => {
    const source = Object.assign(new EventEmitter(), { close: vi.fn() })
    sources.push(source)
    return source.on('change', listener)
  }) as unknown as typeof fs.watch)
  const watcher = new JsonlWatcher(
    0,
    () => true,
    () => {},
  )
  watchers.push(watcher)
  const state = watcher as unknown as { filePath: string; startPolling(): void; checkForNewContent(): Promise<void> }
  const read = vi.spyOn(state, 'checkForNewContent').mockResolvedValue(undefined)
  state.filePath = 'synthetic.jsonl'
  state.startPolling()
  await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledOnce() // closes the registration gap
  read.mockClear()
  return { watcher, state, read, sources, first: sources[0]! }
}

afterEach(() => {
  for (const watcher of watchers.splice(0)) watcher.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('coalesces bursts without waiting for a quiet gap in a continuous stream', async () => {
  const { first, read } = await fixture()
  for (let i = 0; i < 100; i++) {
    first.emit('change', 'change')
    vi.advanceTimersByTime(10)
  }
  expect(read).toHaveBeenCalledTimes(50)
  vi.advanceTimersByTime(1000)
  expect(read).toHaveBeenCalledTimes(50)
})

it.each(['rename', 'error'])('reconciles %s from events without a short poll and stops cleanly', async (reason) => {
  const { first, read, watcher, sources } = await fixture()
  if (reason === 'error') first.emit('error', new Error('watch lost'))
  else first.emit('change', 'rename')
  await vi.advanceTimersByTimeAsync(20)
  expect(read).toHaveBeenCalledTimes(1)
  if (reason === 'error') expect(sources).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(200)
  expect(read).toHaveBeenCalledTimes(1)
  watcher.stop()
  await vi.advanceTimersByTimeAsync(10000)
  expect(read).toHaveBeenCalledTimes(1)
})

it('ignores delayed events and errors from a previous directory', async () => {
  const { first, state, read, sources } = await fixture()
  state.filePath = 'next/next.jsonl'
  state.startPolling()
  await vi.advanceTimersByTimeAsync(0)
  read.mockClear()
  first.emit('change', 'rename')
  first.emit('error', new Error('stale'))
  await vi.advanceTimersByTimeAsync(500)
  expect(read).not.toHaveBeenCalled()
  sources[1]!.emit('change', 'change')
  await vi.advanceTimersByTimeAsync(20)
  expect(read).toHaveBeenCalledOnce()
})
