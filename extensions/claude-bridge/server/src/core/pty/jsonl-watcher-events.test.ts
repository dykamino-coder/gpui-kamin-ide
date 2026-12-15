import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { JsonlWatcher } from './jsonl-watcher'

const watchers: JsonlWatcher[] = []

function fixture() {
  vi.useFakeTimers()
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
  return { watcher, state, read, sources, first: sources[0]! }
}

afterEach(() => {
  for (const watcher of watchers.splice(0)) watcher.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('coalesces bursts without waiting for a quiet gap in a continuous stream', () => {
  const { first, read } = fixture()
  for (let i = 0; i < 100; i++) {
    first.emit('change', 'change')
    vi.advanceTimersByTime(10)
  }
  expect(read).toHaveBeenCalledTimes(50)
  vi.advanceTimersByTime(1000)
  expect(read).toHaveBeenCalledTimes(50)
})

it.each(['rename', 'error'])('switches to the short poll after %s and stops cleanly', (reason) => {
  const { first, read, watcher } = fixture()
  if (reason === 'error') first.emit('error', new Error('watch lost'))
  else first.emit('change', 'rename')
  vi.advanceTimersByTime(20)
  expect(read).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(200)
  expect(read).toHaveBeenCalledTimes(2)
  watcher.stop()
  vi.advanceTimersByTime(10000)
  expect(read).toHaveBeenCalledTimes(2)
})

it('ignores delayed events and errors from a previous file', () => {
  const { first, state, read, sources } = fixture()
  state.filePath = 'next.jsonl'
  state.startPolling()
  first.emit('change', 'rename')
  first.emit('error', new Error('stale'))
  vi.advanceTimersByTime(500)
  expect(read).not.toHaveBeenCalled()
  sources[1]!.emit('change', 'change')
  vi.advanceTimersByTime(20)
  expect(read).toHaveBeenCalledOnce()
})
