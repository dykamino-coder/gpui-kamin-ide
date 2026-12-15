import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { ConfigMailbox } from './session-ws-opening'
import { deferUntilConfigured } from './session-configuration-gate'
import { synchronizeAttachedSession } from './session-attach-configuration'

const driver = vi.hoisted(() => ({ verifyAttach: vi.fn(), reattach: vi.fn() }))
vi.mock('./engine-drivers', () => ({ engineDriver: () => ({ userConfiguration: driver, reattach: driver.reattach }) }))

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

it.each(['claude', 'codex', 'antigravity'] as const)(
  'retries failed and timed-out %s synchronization without closing the stream',
  async (engine) => {
    for (const mode of ['failure', 'timeout', 'validation'] as const) {
      vi.useFakeTimers()
      const frames: any[] = []
      const ws = Object.assign(new EventEmitter(), {
        readyState: 1,
        send: (data: string) => frames.push(JSON.parse(data)),
        close: vi.fn(),
      })
      const session = { engine, launchConfig: { hookSyncFailed: true } } as PtySession
      const mailbox = new ConfigMailbox()
      if (mode === 'validation')
        driver.verifyAttach.mockImplementationOnce(() => {
          throw new Error('invalid snapshot')
        })
      synchronizeAttachedSession({
        session,
        ws: ws as never,
        mailbox,
        config: { configPending: true, configOnAttach: true },
        owns: () => true,
      })
      const resume = vi.fn()
      expect(deferUntilConfigured(session, 'next turn', resume)).toBe(true)
      if (mode === 'timeout') await vi.advanceTimersByTimeAsync(15_000)
      else {
        mailbox.deliver({ hookSyncFailed: mode === 'failure', codexHookProtocol: 1 }, frames[0].attachId)
        await flush()
      }
      expect(frames.find((frame) => frame.type === 'session:error')).toMatchObject({
        fatal: false,
        error: expect.stringContaining('retries automatically'),
      })
      expect(ws.close).not.toHaveBeenCalled()
      expect(resume).not.toHaveBeenCalled()
      expect(session.launchConfig!.hookSyncFailed).toBe(true)
      await vi.advanceTimersByTimeAsync(5000)
      const requests = frames.filter((frame) => frame.type === 'session:config-request')
      expect(requests).toHaveLength(2)
      expect(requests[0].attachId).not.toBe(requests[1].attachId)
      mailbox.deliver({ hookSyncFailed: false, codexHookProtocol: 1 }, requests[1].attachId)
      await flush()
      expect(resume).toHaveBeenCalledOnce()
      expect(session.launchConfig!.hookSyncFailed).toBe(false)
      expect(deferUntilConfigured(session, 'next turn', resume)).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    }
  },
)

it('stops retrying when the attached socket closes', async () => {
  vi.useFakeTimers()
  const ws = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn() })
  const mailbox = new ConfigMailbox()
  synchronizeAttachedSession({
    session: {} as PtySession,
    ws: ws as never,
    mailbox,
    config: { configPending: true, configOnAttach: true },
    owns: () => true,
  })
  ws.emit('close')
  mailbox.reset()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(ws.send).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
