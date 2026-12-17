import { expect, it, vi } from 'vitest'
import { NativeTitleSync } from './native-title-sync'

const config = { serverUrl: 'wss://example.invalid', token: 'test-owner' }
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

it('keeps cached names provisional and publishes a manual rename even when text is unchanged', async () => {
  let resolve!: (response: Response) => void
  const request = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(done => { resolve = done }))
    .mockResolvedValue(new Response(null, { status: 200 }))
  const sync = new NativeTitleSync(request)
  sync.update(config, [{ id: 'one', title: 'Matrix', source: 'saved' }])
  sync.update(config, [{ id: 'one', title: 'Matrix', source: 'custom' }])
  expect(request.mock.calls[0][1]?.body).toBe(JSON.stringify({ title: 'Matrix', source: 'saved' }))
  resolve(new Response(null, { status: 200 }))
  await settle()
  expect(request.mock.calls[1][1]?.body).toBe(JSON.stringify({ title: 'Matrix', source: 'custom' }))
  sync.dispose()
})

it('publishes saved native names and renames, deduplicates, then releases removed chats', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }))
  const sync = new NativeTitleSync(request)
  sync.update(config, [{ id: 'conversation', title: 'Matrix', source: 'custom' }])
  await settle()
  sync.update(config, [{ id: 'conversation', title: 'Matrix', source: 'custom' }])
  expect(request).toHaveBeenCalledTimes(1)
  expect(String(request.mock.calls[0][0])).toBe('https://example.invalid/api/conversations/conversation/title')
  sync.update(config, [{ id: 'conversation', title: 'Renamed Matrix', source: 'custom' }])
  await settle()
  expect(request.mock.calls[1][1]?.body).toBe(JSON.stringify({ title: 'Renamed Matrix', source: 'custom' }))
  sync.update(config, [])
  sync.update(config, [{ id: 'conversation', title: 'Renamed Matrix', source: 'custom' }])
  expect(request).toHaveBeenCalledTimes(3)
  sync.dispose()
})

it('coalesces a rename during a request and aborts requests on disposal', async () => {
  let resolve!: (response: Response) => void
  const request = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(done => { resolve = done }))
    .mockImplementation(() => new Promise(() => {}))
  const sync = new NativeTitleSync(request)
  sync.update(config, [{ id: 'one', title: 'Old', source: 'custom' }])
  sync.update(config, [{ id: 'one', title: 'Newest', source: 'custom' }])
  expect(request).toHaveBeenCalledTimes(1)
  resolve(new Response(null, { status: 200 }))
  await settle()
  expect(request.mock.calls[1][1]?.body).toBe(JSON.stringify({ title: 'Newest', source: 'custom' }))
  const signal = request.mock.calls[1][1]?.signal
  sync.dispose()
  expect(signal?.aborted).toBe(true)
  sync.update(config, [{ id: 'two', title: 'Ignored', source: 'custom' }])
  expect(request).toHaveBeenCalledTimes(2)
})

it('publishes the saved name to the latest server after an in-flight config change', async () => {
  let resolve!: (response: Response) => void
  const request = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(done => { resolve = done }))
    .mockResolvedValue(new Response(null, { status: 200 }))
  const sync = new NativeTitleSync(request)
  sync.update(config, [{ id: 'one', title: 'Matrix', source: 'custom' }])
  sync.update({ serverUrl: 'https://new.invalid', token: 'new-owner' }, [{ id: 'one', title: 'Matrix', source: 'custom' }])
  expect(request).toHaveBeenCalledTimes(1)
  resolve(new Response(null, { status: 200 }))
  await settle()
  expect(String(request.mock.calls[1][0])).toBe('https://new.invalid/api/conversations/one/title')
  expect(request.mock.calls[1][1]?.headers).toMatchObject({ Authorization: 'Bearer new-owner' })
  sync.dispose()
})
