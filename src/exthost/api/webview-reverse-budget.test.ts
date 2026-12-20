import { expect, it, vi } from 'vitest'
import { fixture } from './webview-shim-fixture.js'

const bodyOf = (request: { body: string } | undefined) => JSON.parse(request?.body ?? '{}') as Record<string, unknown>

it('terminates the document only after an explicit refusal, reports the reason and offers Reload', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage('first')
    page.api.postMessage('must not overtake')
    for (let attempt = 0; attempt < 8; attempt++) {
      // A retry may carry the later frame too, but always behind the refused one.
      const body = bodyOf(page.requests[attempt])
      const frames = (body.__kaminFrames as Record<string, unknown>[] | undefined) ?? [body]
      expect(frames[0]).toMatchObject({ transportSequence: 1, msg: 'first' })
      page.requests[attempt]?.respond('rejected')
      await vi.advanceTimersByTimeAsync(250)
    }
    expect(bodyOf(page.requests[8])).toMatchObject({
      __kaminTransportFailed: true,
      transportSequence: 1,
      reason: 'delivery refused',
    })
    page.requests[8]?.finish(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(page.requests).toHaveLength(9)
    expect(page.window.__kaminTransportBanner).toMatch(/Chat view disconnected \(delivery refused\)/)
    expect(() => {
      page.api.postMessage('later')
    }).toThrow(/transport failed for this document: delivery refused/)
  } finally {
    vi.useRealTimers()
  }
})

it('shows the delay banner before native can expire a dispatched item (20 s < 25 s)', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage('slow host')
    await vi.advanceTimersByTimeAsync(20_500)
    expect(page.window.__kaminTransportBanner).toMatch(/delivery deadline/)
  } finally {
    vi.useRealTimers()
  }
})

it('a cancelled document is terminal with its reason', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage('first')
    page.requests[0]?.respond('cancelled')
    await vi.advanceTimersByTimeAsync(0)
    expect(bodyOf(page.requests[1])).toMatchObject({ __kaminTransportFailed: true, reason: 'document cancelled' })
    expect(() => {
      page.api.postMessage('later')
    }).toThrow(/document cancelled/)
  } finally {
    vi.useRealTimers()
  }
})

it('one missed delivery deadline is transient: the same item is retried, then normal traffic flows', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage('hung')
    await vi.advanceTimersByTimeAsync(31_000)
    const messages = page.requests.map(bodyOf)
    expect(messages.some((m) => m.__kaminTransportFailed === true)).toBe(false)
    expect(messages.every((m) => m.transportSequence === 1 && m.msg === 'hung')).toBe(true)
    expect(page.window.__kaminTransportBanner).toMatch(/delivery deadline/)
    page.requests.at(-1)?.respond('ok')
    await vi.advanceTimersByTimeAsync(0)
    expect(page.window.__kaminTransportBanner).toBeNull()
    page.api.postMessage('after')
    expect(bodyOf(page.requests.at(-1))).toMatchObject({ transportSequence: 2, msg: 'after' })
    page.requests.at(-1)?.respond('ok')
    await vi.advanceTimersByTimeAsync(0)
    page.deliver([{ owner: 'owner', document: 'document', sequence: 1, msg: 'still listening' }])
    expect(page.delivered).toEqual(['still listening'])
  } finally {
    vi.useRealTimers()
  }
})

it('busy does not consume the fault budget and the FIFO keeps its order', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage('first')
    for (let i = 0; i < 12; i++) {
      expect(bodyOf(page.requests[i])).toMatchObject({ transportSequence: 1, msg: 'first' })
      page.requests[i]?.respond(i === 11 ? 'ok' : 'busy')
      await vi.advanceTimersByTimeAsync(250)
    }
    page.api.postMessage('second')
    expect(bodyOf(page.requests[12])).toMatchObject({ transportSequence: 2, msg: 'second' })
    page.requests[12]?.finish(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(page.requests).toHaveLength(13)
  } finally {
    vi.useRealTimers()
  }
})
it('waits out a long capacity shortage visibly instead of killing the document', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage('waiting for capacity')
    for (let i = 0; i < 124; i++) {
      page.requests[i]?.respond('busy')
      await vi.advanceTimersByTimeAsync(250)
    }
    expect(page.requests.map(bodyOf).some((m) => m.__kaminTransportFailed === true)).toBe(false)
    expect(page.window.__kaminTransportBanner).toMatch(/retrying/)
    page.requests.at(-1)?.respond('ok')
    await vi.advanceTimersByTimeAsync(0)
    expect(page.window.__kaminTransportBanner).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('acknowledges 64 executed commands in a handful of requests, not one each', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.deliver(
      Array.from({ length: 64 }, (_, i) => ({ owner: 'owner', document: 'document', sequence: i + 1, msg: i })),
    )
    expect(page.delivered).toHaveLength(64)
    const answered = new Set<unknown>()
    while (page.requests.some((r) => !answered.has(r))) {
      for (const r of page.requests.filter((r) => !answered.has(r))) {
        answered.add(r)
        r.respond('ok')
      }
      await vi.advanceTimersByTimeAsync(0)
    }
    const acks = page.requests.flatMap((r) => (bodyOf(r).__kaminAcks as { sequence: number }[] | undefined) ?? [])
    expect(acks.map((a) => a.sequence)).toEqual(Array.from({ length: 64 }, (_, i) => i + 1))
    expect(page.requests).toHaveLength(2)
  } finally {
    vi.useRealTimers()
  }
})