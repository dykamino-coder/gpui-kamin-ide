import { afterEach, expect, it, vi } from 'vitest'
import { LongWork, TURN_MS } from './long-work'

afterEach(() => vi.restoreAllMocks())

it('never keeps the server busy longer than one turn, however many jobs run, and gives each its turn', async () => {
  let clock = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  const PIECE = 3
  let held = 0
  let longest = 0
  const order: number[] = []
  const job = async (id: number): Promise<void> => {
    const work = new LongWork()
    for (let piece = 0; piece < 12; piece++) {
      clock += PIECE
      held += PIECE
      longest = Math.max(longest, held)
      if (order.at(-1) !== id) order.push(id)
      if (work.over()) await work.pause()
    }
  }
  let done = false
  const serve = (): void => {
    held = 0
    if (!done) setImmediate(serve)
  }
  // The jobs come in one after another, as chats do.
  const jobs: Promise<void>[] = []
  serve()
  for (let id = 0; id < 5; id++) {
    jobs.push(job(id))
    await new Promise((resolve) => setImmediate(resolve))
  }
  await Promise.all(jobs)
  done = true
  expect(longest).toBeLessThan(TURN_MS + PIECE * 2)
  // No job runs to its end while the others wait.
  expect(order.length).toBeGreaterThan(5 * 3)
})

it('lets short work through without a wait', () => {
  const work = new LongWork()
  expect(work.over()).toBe(false)
})
