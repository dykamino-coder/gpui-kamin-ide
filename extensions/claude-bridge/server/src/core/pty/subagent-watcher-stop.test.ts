import fs from 'fs'
import fsp from 'fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readHistoryPage } from './jsonl-page'
import { readJsonlLines } from './jsonl-lines'
import { SubagentJsonlWatcher } from './subagent-jsonl-watcher'
import { notifyFileActivity } from '../utils/file-activity'

vi.mock('./jsonl-page', () => ({ readHistoryPage: vi.fn() }))
vi.mock('./jsonl-lines', () => ({ readJsonlLines: vi.fn() }))
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}
const missing = () => Object.assign(new Error('not created yet'), { code: 'ENOENT' })
const stat = (size = 0) => ({ size, dev: 1, ino: 1, mtimeMs: 1, birthtimeMs: 1, isDirectory: () => true }) as fs.Stats
let watcher: SubagentJsonlWatcher
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(fsp, 'access').mockResolvedValue(undefined)
  vi.spyOn(fsp, 'stat').mockResolvedValue(stat())
  vi.spyOn(fs, 'watch').mockImplementation(() => ({ close: vi.fn(), on: vi.fn() }) as unknown as fs.FSWatcher)
  vi.mocked(readHistoryPage).mockResolvedValue({ records: [], nextPos: 0, bytesRead: 0, endPos: 0 })
  vi.mocked(readJsonlLines).mockImplementation(async function* () {})
})
afterEach(async () => {
  watcher?.stop()
  await flush()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
describe('event driven subagent lifetime', () => {
  it.each(['access', 'tail stat', 'tail history', 'replay stat', 'replay read'])(
    'does not resume after stop during %s',
    async (point) => {
      const gate = deferred<void>(),
        entered = deferred<void>(),
        send = vi.fn()
      const pause = async () => {
        entered.resolve()
        await gate.promise
      }
      if (point === 'access') vi.mocked(fsp.access).mockImplementationOnce(pause)
      if (point.endsWith('stat'))
        vi.mocked(fsp.stat).mockImplementationOnce(async () => {
          await pause()
          return stat()
        })
      if (point === 'tail history')
        vi.mocked(readHistoryPage).mockImplementationOnce(async () => {
          await pause()
          return { records: [], nextPos: 0, bytesRead: 0, endPos: 0 }
        })
      if (point === 'replay read') {
        vi.mocked(fsp.stat).mockResolvedValue(stat(1))
        vi.mocked(readJsonlLines).mockImplementation(async function* () {
          await pause()
          yield { text: '{}', start: 0, end: 1, terminated: true }
        })
      }
      watcher = new SubagentJsonlWatcher('agent', '/fixture/agent.jsonl', send, { tailOnly: point.startsWith('tail') })
      const starting = watcher.start()
      await entered.promise
      watcher.stop()
      gate.resolve()
      await starting
      await flush()
      expect(send).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      for (const result of vi.mocked(fs.watch).mock.results)
        expect((result.value as fs.FSWatcher).close).toHaveBeenCalledOnce()
    },
  )
  it('uses file events and one shared slow safety instead of one-second discovery', async () => {
    vi.mocked(fsp.access).mockRejectedValue(missing())
    watcher = new SubagentJsonlWatcher('agent', '/fixture/agent.jsonl', vi.fn())
    await watcher.start()
    await flush()
    const probes = vi.mocked(fsp.access).mock.calls.length
    await vi.advanceTimersByTimeAsync(9_000)
    expect(fsp.access).toHaveBeenCalledTimes(probes)
    vi.mocked(fsp.access).mockResolvedValue(undefined)
    notifyFileActivity('/fixture')
    await flush()
    expect(fsp.access).toHaveBeenCalledTimes(probes + 1)
    expect(vi.getTimerCount()).toBe(1) // shared safety; discovery deadline retired
    watcher.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('serializes discovery and preserves an event received during access', async () => {
    vi.mocked(fsp.access).mockRejectedValue(missing())
    watcher = new SubagentJsonlWatcher('agent', '/fixture/agent.jsonl', vi.fn())
    await watcher.start()
    await flush()
    const gate = deferred<void>()
    vi.mocked(fsp.access)
      .mockImplementationOnce(() => gate.promise)
      .mockResolvedValue(undefined)
    const before = vi.mocked(fsp.access).mock.calls.length
    notifyFileActivity('/fixture')
    notifyFileActivity('/fixture')
    expect(fsp.access).toHaveBeenCalledTimes(before + 1)
    gate.resolve()
    await flush()
    expect(fsp.access).toHaveBeenCalledTimes(before + 1)
    watcher.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('gives up after its command deadline and releases the shared watcher', async () => {
    vi.mocked(fsp.access).mockRejectedValue(missing())
    watcher = new SubagentJsonlWatcher('agent', '/fixture/agent.jsonl', vi.fn())
    await watcher.start()
    await flush()
    await vi.advanceTimersByTimeAsync(121_000)
    expect(vi.getTimerCount()).toBe(0)
    for (const result of vi.mocked(fs.watch).mock.results)
      expect((result.value as fs.FSWatcher).close).toHaveBeenCalledOnce()
  })
  it('repeated start owns one reader; stop cancels a queued file debounce', async () => {
    watcher = new SubagentJsonlWatcher('agent', '/fixture/agent.jsonl', vi.fn())
    await watcher.start()
    await flush()
    await watcher.start()
    expect(fsp.access).toHaveBeenCalledOnce()
    expect(fs.watch).toHaveBeenCalledOnce()
    notifyFileActivity('/fixture')
    expect(vi.getTimerCount()).toBe(2)
    watcher.stop()
    expect(vi.getTimerCount()).toBe(0)
    await watcher.start()
    expect(vi.getTimerCount()).toBe(0)
  })
})
