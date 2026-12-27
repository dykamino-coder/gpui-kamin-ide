import { getEventListeners } from 'node:events'
import { expect, it, vi } from 'vitest'
import { resumeHttpStream } from './http-session'

it('releases every completed retry listener before the next GET', async () => {
  const { signal } = new AbortController()
  const fetch = vi.fn(async () => new Response('', { headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetch)
  try {
    const counts = []
    for (let n = 0; n < 3; n++) {
      const stream = await resumeHttpStream('https://example.invalid', {}, { retryMs: 1, id: String(n) }, signal, undefined)
      await stream.body?.cancel()
      counts.push(getEventListeners(signal, 'abort').length)
    }
    expect(counts).toEqual([0, 0, 0])
  } finally {
    vi.unstubAllGlobals()
  }
})

it('does not send a GET after cancellation before the retry delay', async () => {
  const fetch = vi.fn(async () => new Response('', { headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetch)
  try {
    const error = new Error('cancelled')
    await expect(resumeHttpStream('https://example.invalid', {}, { retryMs: 1, id: '1' }, AbortSignal.abort(error), undefined))
      .rejects.toBe(error)
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('stops a pending retry with the caller’s reason and detaches the listener', async () => {
  const controller = new AbortController()
  const error = new Error('cancel while waiting')
  const pending = resumeHttpStream('https://example.invalid', {}, { retryMs: 10_000, id: '1' }, controller.signal, undefined)
  controller.abort(error)
  await expect(pending).rejects.toBe(error)
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
})
