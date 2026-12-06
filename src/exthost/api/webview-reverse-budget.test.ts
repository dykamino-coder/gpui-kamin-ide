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
      expect(bodyOf(page.requests[attempt])).toMatchObject({ transportSequence: 1, msg: 'first' })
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

it('an expired item is not redelivered, its sender is told, and the FIFO continues in order', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    const told: unknown[] = []
    page.window.__kaminDeliveryExpired = (msg: unknown) => told.push(msg)
    page.api.postMessage('outcome unknown')
    page.api.postMessage('next')
    page.requests[0]?.respond('expired')
    await vi.advanceTimersByTimeAsync(0)
    expect(page.requests.map(bodyOf).map((m) => m.msg)).toEqual(['outcome unknown', 'next'])
    expect(bodyOf(page.requests[1])).toMatchObject({ transportSequence: 2 })
    expect(told).toEqual(['outcome unknown'])
  } finally {
    vi.useRealTimers()
  }
})

it('polls an accepted RPC without consuming its fault budget or overtaking it', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage('first')
    page.api.postMessage('second')
    for (let i = 0; i < 12; i++) {
      page.requests[i]?.respond(i === 11 ? 'ok' : i % 2 ? 'busy' : 'pending')
      await vi.advanceTimersByTimeAsync(250)
    }
    expect(JSON.parse(page.requests[12]?.body ?? '{}')).toMatchObject({ transportSequence: 2, msg: 'second' })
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

it('acknowledges 64 executed commands without waiting for a polling interval', async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.deliver(
      Array.from({ length: 64 }, (_, i) => ({ owner: 'owner', document: 'document', sequence: i + 1, msg: i })),
    )
    expect(page.delivered).toHaveLength(64)
    for (let i = 0; i < 64; i++) {
      expect(JSON.parse(page.requests[i]?.body ?? '{}')).toMatchObject({
        msg: { __kaminAck: true, accepted: true, sequence: i + 1 },
      })
      page.requests[i]?.respond('pending')
      await vi.advanceTimersByTimeAsync(0)
      page.complete(i + 1)
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(page.requests).toHaveLength(64)
  } finally {
    vi.useRealTimers()
  }
})
