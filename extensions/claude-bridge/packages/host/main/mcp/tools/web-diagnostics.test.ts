import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookup } from 'node:dns/promises'
import { webFetch } from './web'

// Synthetic public documentation address. DNS and HTTP stay inside the fixture.
vi.mock('node:dns/promises', () => ({ lookup: vi.fn(async () => [{ address: '203.0.113.11', family: 4 }]) }))
const url = 'https://fixture.example/doc'
afterEach(() => vi.unstubAllGlobals())

describe('workspace WebFetch outcomes', () => {
  it.each([
    ['ENOTFOUND', 'DNS'], ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'TLS'],
    ['ECONNREFUSED', 'connection'], ['UND_ERR_CONNECT_TIMEOUT', 'timed out'],
  ])('identifies %s from a failed fetch without echoing the peer detail', async (code, category) => {
    const cause = Object.assign(new Error('fixture-private-detail'), { code })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed', { cause })))
    const text = (await webFetch({ url, prompt: 'read' })).content[0]!.text
    expect(text).toContain(code)
    expect(text).toContain(category)
    expect(text).not.toContain('fixture-private-detail')
  })
  it.each([403, 407])('retains a received HTTP %i and excludes the response body', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('fixture-private-body', { status })))
    const text = (await webFetch({ url, prompt: 'read' })).content[0]!.text
    expect(text).toContain('HTTP ' + status)
    expect(text).not.toContain('fixture-private-body')
  })
  it('returns the text from a successful workspace request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('readable fixture')))
    expect((await webFetch({ url, prompt: 'read' })).content[0]!.text).toContain('readable fixture')
  })
})

describe('WebFetch stream lifetime', () => {
  it.each([
    [403, {}, 1],
    [200, { 'content-length': '50000000' }, 1],
    [302, { location: '/loop' }, 6],
    [302, { location: 'http://localhost' }, 1],
  ] as const)('closes discarded HTTP %i bodies with headers %j', async (status, headers, count) => {
    const cancel = vi.fn()
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), { status, headers }))
    vi.stubGlobal('fetch', fetch)
    expect((await webFetch({ url })).isError).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(count)
    expect(cancel).toHaveBeenCalledTimes(count)
  })

  it('stops a plain text stream at 500 KiB, even with multibyte chunks', async () => {
    const cancel = vi.fn()
    let sent = 0
    const bytes = Buffer.from('界'.repeat(1024))
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(bytes)
        sent += bytes.length
        if (sent >= 6 * 1024 * 1024) controller.close()
      },
      cancel,
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream)))
    const text = (await webFetch({ url })).content[0]!.text
    expect(text).toContain('[Content truncated at 500KB]')
    expect(text).not.toContain('�')
    expect(Buffer.byteLength(text)).toBeLessThan(501 * 1024)
    expect(sent).toBeLessThan(510 * 1024)
    expect(cancel).toHaveBeenCalledOnce()
    expect(stream.locked).toBe(false)
  })


  it('stops a stalled response reader even if the source ignores the signal and never completes cleanup', async () => {
    const controller = new AbortController()
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const stream = new ReadableStream<Uint8Array>({ cancel })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream)))
    const result = webFetch({ url }, { signal: controller.signal })
    await vi.waitFor(() => expect(stream.locked).toBe(true))
    controller.abort()
    await expect(result).resolves.toMatchObject({ isError: true, content: [{ text: 'Error: Interrupted by user' }] })
    expect(stream.locked).toBe(false)
    expect(cancel).toHaveBeenCalledOnce()
  }, 2000)

  it('counts UTF-8 output bytes even when a non-HTML response contains invalid text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(Buffer.alloc(480 * 1024, 255))))
    const result = await webFetch({ url })
    const text = result.content[0]!.text!
    expect(Buffer.byteLength(text)).toBeLessThan(501 * 1024)
    expect(text).toContain('[Content truncated at 500KB]')
  })

  it('never waits for transport cleanup when discarding a response', async () => {
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ cancel }), { status: 403 })))
    expect((await webFetch({ url })).isError).toBe(true)
    expect(cancel).toHaveBeenCalledOnce()
  }, 2000)

  it('returns during a stalled DNS lookup and never sends a cancelled request', async () => {
    vi.mocked(lookup).mockReturnValueOnce(new Promise<never>(() => {}))
    const controller = new AbortController()
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const pending = webFetch({ url }, { signal: controller.signal })
    controller.abort()
    expect((await pending).content[0]?.text).toContain('Interrupted')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not retry DNS through fetch after the address check failed', async () => {
    vi.mocked(lookup).mockRejectedValueOnce(Object.assign(new Error('private'), { code: 'ENOTFOUND' }))
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect((await webFetch({ url })).content[0]?.text).toContain('DNS lookup failed')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not start a cancelled fetch', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect((await webFetch({ url }, { signal: AbortSignal.abort() })).content[0]?.text).toContain('Interrupted')
    expect(fetch).not.toHaveBeenCalled()
  })
})
