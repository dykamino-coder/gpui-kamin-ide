import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { watchActivity } from './file-activity'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('follows a directory created between the missing-path probe and ancestor watch registration', async () => {
  vi.useFakeTimers()
  const parent = path.resolve('/registration-race')
  const directory = path.join(parent, 'chat')
  let created = false
  const directoryStat = { isDirectory: () => true, dev: 1, ino: 1, birthtimeMs: 1 } as fs.Stats
  const stat = vi.spyOn(fs.promises, 'stat').mockImplementation(async (file) => {
    if (file === directory && !created) throw new Error('ENOENT')
    return directoryStat
  })
  const registrations: Array<{ target: string; change: () => void; watcher: fs.FSWatcher }> = []
  vi.spyOn(fs, 'watch').mockImplementation(
    (file: fs.PathLike, options?: fs.WatchOptions | fs.WatchListener<string>, listener?: fs.WatchListener<string>) => {
      const callback = typeof options === 'function' ? options : listener
      // Creation was already committed when the ancestor's watcher became live;
      // inotify supplies no historical event, nor nested writes on this watcher.
      if (String(file) === parent) created = true
      const watcher = new EventEmitter() as fs.FSWatcher
      watcher.close = vi.fn()
      registrations.push({ target: String(file), change: () => callback!('change', 'thread.jsonl'), watcher })
      return watcher
    },
  )
  const changed = vi.fn()
  const check = vi.fn(async () => {})
  const watch = watchActivity(directory, changed, check)
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(registrations.map(({ target }) => target)).toEqual([parent, directory])
    expect(registrations[0]!.watcher.close).toHaveBeenCalledOnce()
    expect(check).toHaveBeenCalledOnce()
    registrations[1]!.change()
    expect(changed).toHaveBeenCalledExactlyOnceWith('thread.jsonl')
    stat.mockClear()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(stat).not.toHaveBeenCalled()
  } finally {
    watch.close()
  }
  expect(vi.getTimerCount()).toBe(0)
})

it('retains an ancestor creation event received during a pending path probe', async () => {
  vi.useFakeTimers()
  const parent = path.resolve('/pending-registration')
  const directory = path.join(parent, 'chat')
  const pending = Promise.withResolvers<fs.Stats>()
  const directoryStat = { isDirectory: () => true, dev: 1, ino: 1, birthtimeMs: 1 } as fs.Stats
  let probes = 0
  vi.spyOn(fs.promises, 'stat').mockImplementation(async (file) => {
    if (file === directory) {
      if (++probes === 1) throw new Error('ENOENT')
      if (probes === 2) return pending.promise
    }
    return directoryStat
  })
  const registrations: Array<{ target: string; change: () => void }> = []
  vi.spyOn(fs, 'watch').mockImplementation(
    (file: fs.PathLike, options?: fs.WatchOptions | fs.WatchListener<string>, listener?: fs.WatchListener<string>) => {
      const callback = typeof options === 'function' ? options : listener
      const watcher = new EventEmitter() as fs.FSWatcher
      watcher.close = vi.fn()
      registrations.push({ target: String(file), change: () => callback!('rename', 'chat') })
      return watcher
    },
  )
  const check = vi.fn(async () => {})
  const watch = watchActivity(directory, () => {}, check)
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(probes).toBe(2)
    expect(check).not.toHaveBeenCalled()
    registrations[0]!.change()
    pending.reject(new Error('older missing-path result'))
    await vi.advanceTimersByTimeAsync(0)
    expect(registrations.map(({ target }) => target)).toEqual([parent, directory])
    expect(probes).toBe(3)
    expect(check).toHaveBeenCalledOnce()
  } finally {
    watch.close()
  }
  expect(vi.getTimerCount()).toBe(0)
})
