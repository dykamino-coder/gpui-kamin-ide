import { afterEach, expect, it, vi } from 'vitest'
import { ConfigMailbox } from './session-ws-opening'

afterEach(() => vi.useRealTimers())

it('releases a cold opening when the client never delivers its snapshot', async () => {
  vi.useFakeTimers()
  const box = new ConfigMailbox()
  const pending = box.next()
  await vi.advanceTimersByTimeAsync(15000)
  expect(await pending).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
  box.reset()
  const next = box.next()
  box.deliver({ hookSyncFailed: false, codexHookProtocol: 1 })
  expect(await next).toEqual({ hookSyncFailed: false, codexHookProtocol: 1 })
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['failure', 'timeout', 'disconnect', 'send-error', 'missing-protocol'])(
  'does not transfer the live hook policy on %s',
  async (mode) => {
    vi.useFakeTimers()
    const box = new ConfigMailbox()
    const send = vi.fn((frame: string) => {
      if (mode === 'send-error') throw new Error('offline')
      const { attachId } = JSON.parse(frame)
      if (mode === 'failure') box.deliver({ hookSyncFailed: true, codexHookProtocol: 1 }, attachId)
      if (mode === 'missing-protocol') box.deliver({ hookSyncFailed: false }, attachId)
    })
    const result = box.forAttach({ readyState: 1, send } as never, { configPending: true, configOnAttach: true })
    const failed = expect(result).rejects.toThrow('synchronized')
    if (mode === 'disconnect') box.reset()
    if (mode === 'timeout') await vi.advanceTimersByTimeAsync(15000)
    await failed
    expect(vi.getTimerCount()).toBe(0)
    const id = JSON.parse(send.mock.calls[0]![0]).attachId
    box.deliver({ hookSyncFailed: false, codexHookProtocol: 1 }, id)
    box.deliver({ hookSyncFailed: true })
    expect(await box.next()).toEqual({ hookSyncFailed: true })
  },
)
