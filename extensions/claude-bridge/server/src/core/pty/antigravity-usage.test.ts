import { afterEach, describe, expect, it, vi } from 'vitest'

const run = vi.hoisted(() => vi.fn<(args: string[]) => Promise<string>>())
vi.mock('./antigravity-catalog', () => ({ runAntigravityCommand: run }))

const answer = (remaining: number) =>
  JSON.stringify({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon',
            buckets: [{ id: 'gemini-5h', name: '5 hour', window: '5h', remaining_fraction: remaining }],
          },
        ],
      },
    },
  })

describe('shared Antigravity quota reads', () => {
  afterEach(async () => {
    ;(await import('./antigravity-usage')).resetAntigravityUsageForTests()
    run.mockReset()
  })

  it('tells every open chat about a read made for any of them, until that chat ends', async () => {
    const { loadAntigravityUsage, onAntigravityUsage, lastAntigravityBuckets } = await import('./antigravity-usage')
    const idle = vi.fn(() => lastAntigravityBuckets()?.buckets[0]?.remaining)
    const ended = vi.fn()
    const idleLife = new AbortController()
    const endedLife = new AbortController()
    onAntigravityUsage(() => idle(), idleLife.signal)
    onAntigravityUsage(ended, endedLife.signal)

    run.mockResolvedValueOnce(answer(0.8))
    await loadAntigravityUsage(true)
    expect(idle).toHaveLastReturnedWith(0.8)
    expect(ended).toHaveBeenCalledTimes(1)

    endedLife.abort()
    run.mockResolvedValueOnce(answer(0))
    await loadAntigravityUsage(true)
    expect(idle).toHaveLastReturnedWith(0)
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('does not notify from the cache, after a failed read or for an already ended chat', async () => {
    const { loadAntigravityUsage, onAntigravityUsage } = await import('./antigravity-usage')
    const listener = vi.fn()
    const gone = new AbortController()
    gone.abort()
    onAntigravityUsage(listener, gone.signal)
    const live = vi.fn(() => {
      throw new Error('one chat failing must not stop the others')
    })
    const other = vi.fn()
    onAntigravityUsage(live, new AbortController().signal)
    onAntigravityUsage(other, new AbortController().signal)

    run.mockResolvedValueOnce(answer(0.5))
    await loadAntigravityUsage(true)
    await loadAntigravityUsage(false)
    run.mockRejectedValueOnce(new Error('quota service down'))
    await expect(loadAntigravityUsage(true)).rejects.toThrow()

    expect(listener).not.toHaveBeenCalled()
    expect(live).toHaveBeenCalledTimes(1)
    expect(other).toHaveBeenCalledTimes(1)
  })
})
