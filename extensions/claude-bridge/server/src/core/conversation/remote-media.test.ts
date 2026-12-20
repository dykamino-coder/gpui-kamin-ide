import { afterEach, expect, it, vi } from 'vitest'
import { remoteMedia } from './remote-media'

afterEach(() => vi.unstubAllGlobals())

it.each<Record<string, string>>([{}, { 'content-length': '11' }, { 'content-length': '5' }])(
  'cancels oversized responses with headers %j',
  async (headers) => {
    const cancel = vi.fn()
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) =>
      controller.enqueue(new Uint8Array(6)),
    )
    const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 })
    vi.stubGlobal('fetch', async () => new Response(body, { headers: new Headers(headers) }))
    await expect(remoteMedia('https://example.invalid/', 10)).rejects.toThrow('Media too large')
    expect(cancel).toHaveBeenCalledOnce()
    expect(pull).toHaveBeenCalledTimes(headers['content-length'] === '11' ? 0 : 2)
  },
)

it('allows the exact decoded size when compressed length is larger', async () => {
  vi.stubGlobal(
    'fetch',
    async () => new Response('12345', { headers: { 'content-encoding': 'gzip', 'content-length': '30' } }),
  )
  expect((await remoteMedia('https://example.invalid/', 5)).bytes.toString()).toBe('12345')
})
