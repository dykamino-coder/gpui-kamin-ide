// A repair that kept failing (a full or read-only disk) was tried and logged
// ten times a second for as long as the server ran.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { errorLog } from '../logging'
import { TaskMaintenance } from './mcp-task-maintenance'

vi.mock('../logging', () => ({ errorLog: vi.fn() }))
beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(errorLog).mockClear()
})
afterEach(() => {
  vi.useRealTimers()
})

it('a repair that keeps failing is tried after growing pauses, at least once a minute', async () => {
  const at: number[] = []
  const start = performance.now()
  new TaskMaintenance().schedule('task', async () => {
    at.push(Math.round(performance.now() - start))
    throw new Error('disk full')
  })
  await vi.advanceTimersByTimeAsync(600_000)
  expect(at.slice(0, 5)).toEqual([100, 300, 700, 1500, 3100])
  expect(at.length).toBeLessThan(20)
  expect(errorLog).toHaveBeenCalledTimes(at.length)
  expect(Math.max(...at.slice(1).map((time, i) => time - at[i]!))).toBe(60_000)
})

it('a repair that succeeds at last is done with', async () => {
  let failures = 6
  const work = vi.fn(async () => {
    if (failures-- > 0) throw new Error('disk full')
  })
  new TaskMaintenance().schedule('task', work)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(work).toHaveBeenCalledTimes(7)
  expect(vi.getTimerCount()).toBe(0)
})

it('a new repair does not wait for one that keeps failing', async () => {
  const maintenance = new TaskMaintenance()
  maintenance.schedule('failing', () => Promise.reject(new Error('disk full')))
  await vi.advanceTimersByTimeAsync(300_000)
  const fresh = vi.fn(async () => {})
  maintenance.schedule('fresh', fresh)
  await vi.advanceTimersByTimeAsync(100)
  expect(fresh).toHaveBeenCalledTimes(1)
})

it('a repair asked for again while it runs is not lost', async () => {
  const maintenance = new TaskMaintenance()
  const again = vi.fn(async () => {})
  maintenance.schedule('task', async () => maintenance.schedule('task', again))
  await vi.advanceTimersByTimeAsync(300)
  expect(again).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
