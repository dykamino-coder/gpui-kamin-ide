import { getEventListeners } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { LspRequests } from './plugin-lsp-requests'

afterEach(() => vi.useRealTimers())

it('cancels only the expired request and drops late replies without touching its neighbour', async () => {
  vi.useFakeTimers()
  const write = vi.fn()
  const peer = new LspRequests(write, () => 'fixture')
  const task = new AbortController()
  const slow = peer.send('textDocument/hover', {}, 100, task.signal)
  const other = peer.send('textDocument/definition', {}, 200, task.signal)
  const failure = expect(slow).rejects.toThrow('timed out waiting for textDocument/hover')
  await vi.advanceTimersByTimeAsync(100)
  await failure
  expect(write.mock.calls[2]![0]).toEqual({ method: '$/cancelRequest', params: { id: 1 } })
  expect(getEventListeners(task.signal, 'abort')).toHaveLength(1)
  peer.reply(1, 'late')
  peer.reply(2, 'definition')
  expect(await other).toBe('definition')
  task.abort()
  expect(write).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
  expect(getEventListeners(task.signal, 'abort')).toHaveLength(0)
})

it('releases all timers and signals on transport failure and rejects requests cancelled before send', async () => {
  vi.useFakeTimers()
  const write = vi.fn()
  const peer = new LspRequests(write, () => 'fixture')
  const task = new AbortController()
  const send = () => peer.send('textDocument/references', {}, 5000, task.signal)
  const results = Promise.allSettled([send(), send()])
  peer.failAll(new Error('process exited'))
  expect(await results).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }])
  write.mockImplementationOnce(() => { throw new Error('cannot write') })
  await expect(send()).rejects.toThrow('cannot write')
  expect(getEventListeners(task.signal, 'abort')).toHaveLength(0)
  task.abort(new Error('stale task'))
  await expect(send()).rejects.toThrow('stale task')
  expect(write).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})
