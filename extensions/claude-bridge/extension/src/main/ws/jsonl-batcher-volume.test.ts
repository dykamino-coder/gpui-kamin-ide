import { afterEach, expect, it, vi } from 'vitest'
import { JsonlBatcher } from '@kamin/bridge-client/host'

afterEach(() => { vi.useRealTimers() })

it('drains huge batches in bounded messages in order, including a forced replay flush', () => {
  vi.useFakeTimers()
  const seen = new Map<string, number>()
  const send = (channel: string, tab: string, ...args: any[]) => {
    const rows = channel === 'jsonl-entries' ? args[0] : args[1]
    const key = channel === 'jsonl-entries' ? tab : args[2]
    expect(rows.length).toBeLessThanOrEqual(150)
    const start = seen.get(key) ?? 0
    expect(rows[0]).toBe(start)
    expect(rows.at(-1)).toBe(start + rows.length - 1)
    seen.set(key, start + rows.length)
  }
  const batch = new JsonlBatcher({ isDestroyed: () => false, webContents: { send } } as any, 'main')
  const rows = Array.from({ length: 200_000 }, (_, i) => i)
  batch.queueMain(rows)
  batch.queueSubagent('a', 'worker', 'a', rows)
  batch.queueSubagent('b', 'worker', 'b', [0])
  vi.advanceTimersByTime(50)
  expect(seen.get('a')).toBe(150)
  batch.queueSubagent('a', 'worker', 'a', [rows.length])
  batch.flushSubagent()
  batch.flushMain()
  expect(Object.fromEntries(seen)).toEqual({ a: rows.length + 1, b: 1, main: rows.length })
  expect(vi.getTimerCount()).toBe(0)
  const done = vi.fn()
  seen.clear()
  batch.drainMainThen(rows, done)
  batch.flushMain()
  expect(done).toHaveBeenCalledOnce()
  expect(seen.get('main')).toBe(rows.length)
})
