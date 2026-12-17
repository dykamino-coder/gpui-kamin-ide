import { afterEach, expect, it, vi } from 'vitest'
import { measuredOutput, sessionChunkStats } from './chunk-stats'

afterEach(() => vi.restoreAllMocks())

it('counts every chunk, reads the clock twice per 64 chunks and retains one counter object', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1)
  const session = {}
  let consumed = 0
  const output = measuredOutput(session, () => consumed++)
  const stats = sessionChunkStats(session)
  for (let i = 0; i < 1024; i++) output('x')
  expect(sessionChunkStats(session)).toBe(stats)
  expect(stats?.outputChunks).toBe(1024)
  expect(stats?.outputSamples).toBe(16)
  expect(clock).toHaveBeenCalledTimes(32)
  expect(consumed).toBe(1024)
})

it('records a sampled failure without swallowing it', () => {
  const session = {}
  const output = measuredOutput(session, () => {
    throw new Error('consumer failed')
  })
  expect(() => output('x')).toThrow('consumer failed')
  expect(sessionChunkStats(session)?.outputSamples).toBe(1)
})
