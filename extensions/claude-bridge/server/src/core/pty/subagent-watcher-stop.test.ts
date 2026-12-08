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
  vi.spyOn(fs, 'watch').mockImplementation(() => ({ close: vi.fn(), on: vi.fn() }) as unknown as fs.FSWatcher)
  vi.mocked(readHistoryPage).mockResolvedValue({ records: [], nextPos: 0, bytesRead: 0, endPos: 0 })
  vi.mocked(readJsonlLines).mockImplementation(async function* () {})
})
afterEach(() => {
  watcher?.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('subagent start cancellation', () => {
  it.each(
    ['first then second', 'second then first'].flatMap((order) =>
      ['tail-only stat', 'tail-only history page', 'initial replay stat', 'initial replay file read'].map((point) => ({
        order,
        point,
      })),
    ),
  )('stops during $point after slow discovery replies $order', async ({ order, point }) => {
    const discoveries = [deferred<void>(), deferred<void>()]
    const entered = deferred<void>()
    const read = deferred<void>()
    vi.mocked(fsp.access).mockRejectedValueOnce(new Error('not created yet'))
    for (const discovery of discoveries) vi.mocked(fsp.access).mockImplementationOnce(() => discovery.promise)
    if (point.endsWith('stat')) {
      vi.mocked(fsp.stat).mockImplementationOnce(async () => {
        entered.resolve()
        await read.promise
        return { size: 0 } as fs.Stats
      })
    } else if (point === 'tail-only history page') {
      vi.mocked(readHistoryPage).mockImplementationOnce(async () => {
        entered.resolve()
        await read.promise
        return { records: [], nextPos: 0, bytesRead: 0, endPos: 0 }
      })
    } else {
      vi.mocked(fsp.stat).mockResolvedValue({ size: 1 } as fs.Stats)
      vi.mocked(readJsonlLines).mockImplementation(async function* () {
        entered.resolve()
        await read.promise
        yield { text: '{}', start: 0, end: 1, terminated: true }
      })
    }
    const send = vi.fn()
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', send, {
      tailOnly: point.startsWith('tail-only'),
    })
    await watcher.start()
    await vi.advanceTimersByTimeAsync(2000)
    for (const index of order === 'first then second' ? [0, 1] : [1, 0]) {
      discoveries[index]!.resolve()
      await flush()
    }
    await entered.promise
    watcher.stop()
    expect(vi.getTimerCount()).toBe(0)
    read.resolve()
    await flush()
    expect(vi.getTimerCount()).toBe(0)
    expect(send).not.toHaveBeenCalled()
    for (const result of vi.mocked(fs.watch).mock.results)
      expect((result.value as fs.FSWatcher).close).toHaveBeenCalledOnce()
  })

  it.each(
    ['first then second', 'second then first'].flatMap((order) =>
      ['before replies', 'between replies', 'after replies'].map((stopAt) => ({ order, stopAt })),
    ),
  )('cleans up slow discovery: $order, stop $stopAt', async ({ order, stopAt }) => {
    const gates = [deferred<void>(), deferred<void>()]
    let inFlight = 0
    let peak = 0
    vi.mocked(fsp.access).mockRejectedValueOnce(new Error('not created yet'))
    for (const gate of gates) {
      vi.mocked(fsp.access).mockImplementationOnce(async () => {
        peak = Math.max(peak, ++inFlight)
        await gate.promise
        inFlight--
      })
    }
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', vi.fn())
    await watcher.start()
    await vi.advanceTimersByTimeAsync(2000)
    const indices = order === 'first then second' ? [0, 1] : [1, 0]
    if (stopAt === 'before replies') watcher.stop()
    gates[indices[0]!]!.resolve()
    await flush()
    if (stopAt === 'between replies') watcher.stop()
    gates[indices[1]!]!.resolve()
    await flush()
    watcher.stop()
    expect(vi.getTimerCount()).toBe(0)
    expect(peak).toBe(1)
    expect(fs.watch).toHaveBeenCalledTimes(
      stopAt === 'after replies' ? 1 : stopAt === 'before replies' ? 0 : order === 'first then second' ? 1 : 0,
    )
    for (const result of vi.mocked(fs.watch).mock.results) {
      expect((result.value as fs.FSWatcher).close).toHaveBeenCalledOnce()
    }
  })

  it('starts only one reader when start is repeated during access or tail setup', async () => {
    const access = deferred<void>()
    const stat = deferred<fs.Stats>()
    vi.mocked(fsp.access).mockImplementationOnce(() => access.promise)
    vi.mocked(fsp.stat).mockImplementationOnce(() => stat.promise)
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', vi.fn(), { tailOnly: true })
    const first = watcher.start()
    await watcher.start()
    access.resolve()
    await first
    await flush()
    await watcher.start()
    stat.resolve({ size: 0 } as fs.Stats)
    await flush()
    expect(fsp.access).toHaveBeenCalledOnce()
    expect(fs.watch).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)
    watcher.stop()
    await watcher.start()
    expect(vi.getTimerCount()).toBe(0)
  })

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

describe('subagent file wait', () => {
  const missing = () => Object.assign(new Error('no such file'), { code: 'ENOENT' })

  it('waits for the file again when the first read of a tail-only file fails', async () => {
    vi.mocked(fsp.stat).mockRejectedValueOnce(missing())
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', vi.fn(), { tailOnly: true })
    await watcher.start()
    await flush()
    expect(fs.watch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    expect(fs.watch).toHaveBeenCalledOnce()
  })

  it('finds a file that appears while the last check before the deadline is still reading', async () => {
    const started = Date.now()
    const slow = deferred<void>()
    let there = false
    vi.mocked(fsp.access).mockImplementation(async () => {
      if (Date.now() - started === 119_000) await slow.promise
      else if (there) return
      throw missing()
    })
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', vi.fn())
    await watcher.start()
    await vi.advanceTimersByTimeAsync(120_000)
    there = true
    slow.resolve()
    await flush()
    expect(fs.watch).toHaveBeenCalledOnce()
  })

  it('gives up after the deadline and leaves no timer', async () => {
    vi.mocked(fsp.access).mockRejectedValue(missing())
    watcher = new SubagentJsonlWatcher('agent-a', '/fixture/agent.jsonl', vi.fn())
    await watcher.start()
    await vi.advanceTimersByTimeAsync(121_000)
    await flush()
    expect(vi.getTimerCount()).toBe(0)
    expect(fs.watch).not.toHaveBeenCalled()
  })
})
