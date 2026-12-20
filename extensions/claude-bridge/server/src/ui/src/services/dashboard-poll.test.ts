import { describe, expect, it } from 'vitest'
import { createPoll, pollAge, type PollState } from './dashboard-poll'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('dashboard poll (audit J3)', () => {
  it('keeps one request in flight per data set', async () => {
    const calls: ReturnType<typeof deferred<number>>[] = []
    const shown: number[] = []
    const state = { value: { lastSuccessAt: null, error: null } as PollState }
    const poll = createPoll(
      () => {
        const d = deferred<number>()
        calls.push(d)
        return d.promise
      },
      (v) => shown.push(v),
      state,
      { now: () => 1000 },
    )
    expect(poll()).toBe(true)
    expect(poll()).toBe(false)
    expect(calls).toHaveLength(1)
    calls[0]!.resolve(1)
    await flush()
    expect(shown).toEqual([1])
    expect(state.value).toEqual({ lastSuccessAt: 1000, error: null })
    expect(poll()).toBe(true)
    expect(calls).toHaveLength(2)
  })

  it('never lets an older answer replace a newer one after a stuck request', async () => {
    let clock = 0
    const calls: ReturnType<typeof deferred<string>>[] = []
    const shown: string[] = []
    const state = { value: { lastSuccessAt: null, error: null } as PollState }
    const poll = createPoll(
      () => {
        const d = deferred<string>()
        calls.push(d)
        return d.promise
      },
      (v) => shown.push(v),
      state,
      { now: () => clock, stuckMs: 30_000 },
    )
    poll()
    clock = 10_000
    expect(poll()).toBe(false)
    clock = 31_000
    // The first one is stuck: a new measurement starts.
    expect(poll()).toBe(true)
    calls[1]!.resolve('new')
    await flush()
    calls[0]!.resolve('old')
    await flush()
    expect(shown).toEqual(['new'])
  })

  it('reports a failure and keeps the time of the last success', async () => {
    let clock = 5000
    let fail = false
    const state = { value: { lastSuccessAt: null, error: null } as PollState }
    const poll = createPoll(
      () => (fail ? Promise.reject(new Error('HTTP 502')) : Promise.resolve(1)),
      () => {},
      state,
      { now: () => clock },
    )
    poll()
    await flush()
    fail = true
    clock = 9000
    poll()
    await flush()
    expect(state.value).toEqual({ lastSuccessAt: 5000, error: 'HTTP 502' })
    expect(pollAge(state.value, 12_000)).toEqual({ text: '7s ago · HTTP 502', stale: true })
    fail = false
    poll()
    await flush()
    expect(pollAge(state.value, 9500)).toEqual({ text: '0s ago', stale: false })
    expect(pollAge({ lastSuccessAt: null, error: null }, 0)).toEqual({ text: '—', stale: false })
  })
})
