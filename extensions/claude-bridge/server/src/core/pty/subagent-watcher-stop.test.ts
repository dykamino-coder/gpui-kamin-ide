import fs from 'fs'
import fsp from 'fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readHistoryPage } from './jsonl-page'
import { readJsonlLines } from './jsonl-lines'
import { REPLAY_BATCH_RECORDS } from './jsonl-replay'
import { SubagentJsonlWatcher } from './subagent-jsonl-watcher'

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
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
let watcher: SubagentJsonlWatcher
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(fsp, 'access').mockResolvedValue(undefined)
  vi.spyOn(fsp, 'stat').mockResolvedValue({ size: 0 } as fs.Stats)
  vi.spyOn(fs, 'watch').mockReturnValue({ close: vi.fn(), on: vi.fn() } as unknown as fs.FSWatcher)
  vi.mocked(readHistoryPage).mockResolvedValue({ records: [], nextPos: 0, bytesRead: 0, endPos: 0 })
  vi.mocked(readJsonlLines).mockImplementation(async function* () {})
})
afterEach(() => {
  watcher?.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('subagent start cancellation', () => {
  it.each([
    'initial access: present',
    'initial access: missing',
    'discovery access: present',
    'discovery access: missing',
    'tail-only stat',
    'tail-only history page',
    'initial replay stat',
    'initial replay file read',
  ])('leaves zero active timers after stop during %s', async (point) => {
    const gate = deferred<void>()
    const entered = deferred<void>()
    const access = async () => {
      entered.resolve()
      await gate.promise
      if (point.endsWith('missing')) throw new Error('file disappeared')
    }
    if (point.startsWith('initial access')) vi.mocked(fsp.access).mockImplementationOnce(access)
    if (point.startsWith('discovery')) {
      vi.mocked(fsp.access).mockRejectedValueOnce(new Error('not created yet')).mockImplementationOnce(access)
    }
    if (point.endsWith('stat'))
      vi.mocked(fsp.stat).mockImplementationOnce(async () => {
        entered.resolve()
        await gate.promise
        return { size: 0 } as fs.Stats
      })
    if (point === 'tail-only history page')
      vi.mocked(readHistoryPage).mockImplementationOnce(async () => {
        entered.resolve()
        await gate.promise
        return { records: [], nextPos: 0, bytesRead: 0, endPos: 0 }
      })
    if (point === 'initial replay file read') {
      vi.mocked(fsp.stat).mockResolvedValue({ size: 1 } as fs.Stats)
      vi.mocked(readJsonlLines).mockImplementation(async function* () {
        entered.resolve()
        await gate.promise
        yield { text: '{}', start: 0, end: 1, terminated: true }
      })
    }
    const send = vi.fn()
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', send, {
      tailOnly: point.startsWith('tail-only'),
    })
    const starting = watcher.start()
    if (point.startsWith('discovery')) {
      await starting
      vi.advanceTimersByTime(1000)
    }
    await entered.promise
    watcher.stop()
    expect(vi.getTimerCount()).toBe(0)
    gate.resolve()
    await starting
    await flush()
    expect(vi.getTimerCount()).toBe(0)
    expect(send).not.toHaveBeenCalled()
    if (point === 'tail-only stat') expect(readHistoryPage).not.toHaveBeenCalled()
  })

  it('cancels a queued filesystem debounce on stop', async () => {
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', vi.fn())
    await watcher.start()
    await flush()
    const callback = (vi.mocked(fs.watch).mock.calls[0] as unknown as [unknown, unknown, (event: string) => void])[2]
    callback('change')
    expect(vi.getTimerCount()).toBe(2)
    watcher.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels the initial replay batch gap and does not deliver after stop', async () => {
    const entered = deferred<void>()
    vi.mocked(fsp.stat).mockResolvedValue({ size: REPLAY_BATCH_RECORDS + 1 } as fs.Stats)
    vi.mocked(readJsonlLines).mockImplementation(async function* () {
      for (let i = 0; i <= REPLAY_BATCH_RECORDS; i++) {
        yield { text: '{}', start: i, end: i + 1, terminated: true }
      }
      entered.resolve()
    })
    const send = vi.fn()
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', send)
    await watcher.start()
    await entered.promise
    await flush()
    expect(send).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(2)
    watcher.stop()
    expect(vi.getTimerCount()).toBe(0)
    await flush()
    expect(send).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
